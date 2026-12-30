//! Validated scalar reference distances and optional runtime-dispatched SIMD.
//!
//! All accumulation uses `f64` (including SIMD lanes) so subtracting finite
//! `f32` inputs does not overflow in an intermediate `f32`. Scores exposed to
//! callers are finite `f32`, and configurations producing unrepresentable
//! scores fail explicitly. These kernels prove no ANN recall claim.

use crate::{Result, SampoError};

/// All scores have the same ordering convention: **smaller is better**.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Metric {
    SquaredL2,
    /// `1 - cosine_similarity`; returns an error for zero-norm vectors.
    Cosine,
    /// Negative inner product; minimizing it maximizes the dot product.
    NegativeDot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Backend {
    Scalar,
    Avx2,
    Neon,
}

/// Reports the backend that *will* be chosen on this CPU, not an asserted
/// speedup. A scalar implementation is always available.
pub fn selected_backend() -> Backend {
    #[cfg(target_arch = "x86_64")]
    if std::is_x86_feature_detected!("avx2") {
        return Backend::Avx2;
    }

    #[cfg(target_arch = "aarch64")]
    if std::arch::is_aarch64_feature_detected!("neon") {
        return Backend::Neon;
    }

    Backend::Scalar
}

/// Strict validation is performed before SIMD dispatch, including the tail.
pub fn validate_pair(a: &[f32], b: &[f32]) -> Result<()> {
    if a.len() != b.len() {
        return Err(SampoError::DimensionMismatch {
            expected: a.len(),
            got: b.len(),
        });
    }
    if a.is_empty() {
        return Err(SampoError::InvalidConfiguration(
            "vector dimension must be positive",
        ));
    }
    if a.iter().chain(b.iter()).any(|x| !x.is_finite()) {
        return Err(SampoError::NonFiniteInput);
    }
    Ok(())
}

/// Squared Euclidean distance without an unnecessary square root.
pub fn squared_l2(a: &[f32], b: &[f32]) -> Result<f32> {
    validate_pair(a, b)?;
    finite_f32(raw_sum::<true>(a, b))
}

/// Inner product (larger is better; use [`Metric::NegativeDot`] for search).
pub fn dot(a: &[f32], b: &[f32]) -> Result<f32> {
    validate_pair(a, b)?;
    finite_f32(raw_sum::<false>(a, b))
}

/// Cosine distance in `[0, 2]` for nonzero finite vectors.
///
/// Evaluates `0.5 * ||a/||a|| - b/||b||||²`, which avoids the catastrophic
/// cancellation in `1 - dot(a,b)/(||a||*||b||)` for nearly parallel vectors.
pub fn cosine_distance(a: &[f32], b: &[f32]) -> Result<f32> {
    validate_pair(a, b)?;
    let norm_a2 = raw_sum::<false>(a, a);
    let norm_b2 = raw_sum::<false>(b, b);
    finite_f32(cosine_from_norms(a, b, norm_a2, norm_b2)?)
}

pub fn score(a: &[f32], b: &[f32], metric: Metric) -> Result<f32> {
    match metric {
        Metric::SquaredL2 => squared_l2(a, b),
        Metric::Cosine => cosine_distance(a, b),
        Metric::NegativeDot => {
            validate_pair(a, b)?;
            finite_f32(-raw_sum::<false>(a, b))
        }
    }
}

/// Validated `f64` score for ordering exact-scan candidates without rounding
/// away distinctions smaller than one `f32` ULP at large distances.
///
/// The input values are exactly representable `f32` numbers; accumulation
/// itself remains IEEE-754 `f64` and is not an arbitrary-precision proof of
/// the real-number ordering for pathological cancellation.
pub fn score_f64(a: &[f32], b: &[f32], metric: Metric) -> Result<f64> {
    validate_pair(a, b)?;
    let query_norm = (metric == Metric::Cosine).then(|| raw_sum::<false>(a, a));
    score_f64_validated(a, b, metric, query_norm)
}

// Both entry points use the same backend and scoring semantics.
fn score_f64_validated(
    a: &[f32],
    b: &[f32],
    metric: Metric,
    query_norm: Option<f64>,
) -> Result<f64> {
    let value = match metric {
        Metric::SquaredL2 => raw_sum::<true>(a, b),
        Metric::NegativeDot => -raw_sum::<false>(a, b),
        Metric::Cosine => cosine_from_norms(
            a,
            b,
            query_norm.expect("cosine query norm"),
            raw_sum::<false>(b, b),
        )?,
    };
    if !value.is_finite() {
        return Err(SampoError::NumericalFailure(
            "distance or inner product is not representable as finite f64",
        ));
    }
    Ok(if value == 0.0 { 0.0 } else { value })
}

pub const MAX_BATCH_ROWS: usize = 16_384;
pub const MAX_BATCH_COORDINATES: usize = 16_777_216;

#[derive(Debug, Clone, Copy)]
pub struct BatchLimits {
    pub max_rows: usize,
    pub max_coordinates: usize,
}

impl Default for BatchLimits {
    fn default() -> Self {
        Self {
            max_rows: MAX_BATCH_ROWS,
            max_coordinates: MAX_BATCH_COORDINATES,
        }
    }
}

/// Research-only bounded row-major vector scoring. Validates query once and
/// reuses its cosine norm, preserving the existing backend's f64 score order.
/// No retrieval, authorization, accelerator offload or recall guarantee.
pub fn score_batch_f64(
    query: &[f32],
    rows: &[f32],
    metric: Metric,
    limits: BatchLimits,
) -> Result<Vec<f64>> {
    let dimension = query.len();
    if dimension == 0
        || dimension > crate::MAX_DIMENSION
        || limits.max_rows > MAX_BATCH_ROWS
        || limits.max_coordinates > MAX_BATCH_COORDINATES
        || rows.len() > limits.max_coordinates
        || !rows.len().is_multiple_of(dimension)
        || rows.len() / dimension > limits.max_rows
    {
        return Err(SampoError::InvalidConfiguration(
            "invalid or over-budget score batch",
        ));
    }
    if query.iter().chain(rows).any(|v| !v.is_finite()) {
        return Err(SampoError::NonFiniteInput);
    }
    let query_norm = (metric == Metric::Cosine).then(|| raw_sum::<false>(query, query));
    if query_norm.is_some_and(|norm| norm <= 0.0) {
        return Err(SampoError::InvalidConfiguration(
            "cosine distance requires nonzero vector norms",
        ));
    }
    let mut result = Vec::new();
    result
        .try_reserve_exact(rows.len() / dimension)
        .map_err(|_| SampoError::InvalidConfiguration("score batch allocation failed"))?;
    for row in rows.chunks_exact(dimension) {
        result.push(score_f64_validated(query, row, metric, query_norm)?);
    }
    Ok(result)
}

#[cfg(test)]
mod batch_tests {
    use super::*;
    #[test]
    fn batch_matches_single_scores_bitwise() {
        let query = [1., -2., 3., 0., 4.];
        let rows = [
            1., 2., 3., 4., 5., -1., -2., -3., 1., 1., 1., -2., 3., 0., 4.,
        ];
        for metric in [Metric::SquaredL2, Metric::NegativeDot, Metric::Cosine] {
            let batch = score_batch_f64(&query, &rows, metric, BatchLimits::default()).unwrap();
            for (actual, row) in batch.iter().zip(rows.chunks_exact(query.len())) {
                assert_eq!(
                    actual.to_bits(),
                    score_f64(&query, row, metric).unwrap().to_bits()
                );
            }
        }
    }

    #[test]
    fn batch_rejects_shape_budgets_nonfinite_and_zero_norm() {
        let l = BatchLimits::default();
        assert!(score_batch_f64(&[], &[], Metric::SquaredL2, l).is_err());
        assert!(score_batch_f64(&[1., 2.], &[1.], Metric::SquaredL2, l).is_err());
        assert!(
            score_batch_f64(
                &[1.],
                &[1., 2.],
                Metric::SquaredL2,
                BatchLimits {
                    max_rows: 1,
                    max_coordinates: 2
                }
            )
            .is_err()
        );
        assert!(
            score_batch_f64(
                &[1.],
                &[1.],
                Metric::SquaredL2,
                BatchLimits {
                    max_rows: 1,
                    max_coordinates: 0
                }
            )
            .is_err()
        );
        assert!(score_batch_f64(&[f32::NAN], &[1.], Metric::SquaredL2, l).is_err());
        assert!(score_batch_f64(&[1.], &[1., f32::INFINITY], Metric::SquaredL2, l).is_err());
        assert!(score_batch_f64(&[0.], &[], Metric::Cosine, l).is_err());
        assert!(score_batch_f64(&[1.], &[1., 0.], Metric::Cosine, l).is_err());
        assert!(
            score_batch_f64(&[1.], &[], Metric::SquaredL2, l)
                .unwrap()
                .is_empty()
        );
    }
}

/// Public, backend-independent reference useful for differential test
/// harnesses, including testing on hosts where AVX2/NEON is unavailable.
pub fn scalar_score(a: &[f32], b: &[f32], metric: Metric) -> Result<f32> {
    validate_pair(a, b)?;
    match metric {
        Metric::SquaredL2 => finite_f32(scalar_sum::<true>(a, b)),
        Metric::NegativeDot => finite_f32(-scalar_sum::<false>(a, b)),
        Metric::Cosine => finite_f32(cosine_from_norms(
            a,
            b,
            scalar_sum::<false>(a, a),
            scalar_sum::<false>(b, b),
        )?),
    }
}

fn cosine_from_norms(a: &[f32], b: &[f32], norm_a2: f64, norm_b2: f64) -> Result<f64> {
    if norm_a2 <= 0.0 || norm_b2 <= 0.0 {
        return Err(SampoError::InvalidConfiguration(
            "cosine distance requires nonzero vector norms",
        ));
    }
    let norm_a = norm_a2.sqrt();
    let norm_b = norm_b2.sqrt();
    let mut delta_squared = 0.0_f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let difference = f64::from(x) / norm_a - f64::from(y) / norm_b;
        delta_squared += difference * difference;
    }
    // The real-arithmetic value is in [0, 2]. Clamp last-bit roundoff only.
    Ok((0.5 * delta_squared).clamp(0.0, 2.0))
}

fn finite_f32(value: f64) -> Result<f32> {
    if !value.is_finite() || value.abs() > f64::from(f32::MAX) {
        return Err(SampoError::NumericalFailure(
            "distance or inner product is not representable as finite f32",
        ));
    }
    let rounded = value as f32;
    // Canonicalize signed zero for deterministic (score, id) ordering.
    Ok(if rounded == 0.0 { 0.0 } else { rounded })
}

/// Reference implementation, entirely `f64` arithmetic. `SQUARED` selects
/// squared difference (`true`) or dot product (`false`).
fn scalar_sum<const SQUARED: bool>(a: &[f32], b: &[f32]) -> f64 {
    a.iter().zip(b.iter()).fold(0.0f64, |acc, (&x, &y)| {
        let x = f64::from(x);
        let y = f64::from(y);
        if SQUARED {
            let delta = x - y;
            acc + delta * delta
        } else {
            acc + x * y
        }
    })
}

fn raw_sum<const SQUARED: bool>(a: &[f32], b: &[f32]) -> f64 {
    match selected_backend() {
        #[cfg(target_arch = "x86_64")]
        Backend::Avx2 => {
            // Runtime feature detection guards every target-feature call.
            unsafe { avx2_sum::<SQUARED>(a, b) }
        }
        #[cfg(target_arch = "aarch64")]
        Backend::Neon => {
            // Runtime feature detection guards every target-feature call.
            unsafe { neon_sum::<SQUARED>(a, b) }
        }
        _ => scalar_sum::<SQUARED>(a, b),
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn avx2_sum<const SQUARED: bool>(a: &[f32], b: &[f32]) -> f64 {
    use core::arch::x86_64::*;

    let (mut low_acc, mut high_acc) = (_mm256_setzero_pd(), _mm256_setzero_pd());
    let mut i = 0;
    while i + 8 <= a.len() {
        // Load 8 f32 values, promote to 8 f64 values before arithmetic.
        let (al, ah, bl, bh) = unsafe {
            let va = _mm256_loadu_ps(a.as_ptr().add(i));
            let vb = _mm256_loadu_ps(b.as_ptr().add(i));
            (
                _mm256_cvtps_pd(_mm256_castps256_ps128(va)),
                _mm256_cvtps_pd(_mm256_extractf128_ps(va, 1)),
                _mm256_cvtps_pd(_mm256_castps256_ps128(vb)),
                _mm256_cvtps_pd(_mm256_extractf128_ps(vb, 1)),
            )
        };
        let (low_term, high_term) = if SQUARED {
            let dl = _mm256_sub_pd(al, bl);
            let dh = _mm256_sub_pd(ah, bh);
            (_mm256_mul_pd(dl, dl), _mm256_mul_pd(dh, dh))
        } else {
            (_mm256_mul_pd(al, bl), _mm256_mul_pd(ah, bh))
        };
        low_acc = _mm256_add_pd(low_acc, low_term);
        high_acc = _mm256_add_pd(high_acc, high_term);
        i += 8;
    }
    let (mut low, mut high) = ([0f64; 4], [0f64; 4]);
    unsafe {
        _mm256_storeu_pd(low.as_mut_ptr(), low_acc);
        _mm256_storeu_pd(high.as_mut_ptr(), high_acc);
    }
    let mut total = low.into_iter().chain(high).sum::<f64>();
    while i < a.len() {
        let x = f64::from(a[i]);
        let y = f64::from(b[i]);
        if SQUARED {
            let d = x - y;
            total += d * d;
        } else {
            total += x * y;
        }
        i += 1;
    }
    total
}

#[cfg(target_arch = "aarch64")]
#[target_feature(enable = "neon")]
unsafe fn neon_sum<const SQUARED: bool>(a: &[f32], b: &[f32]) -> f64 {
    use core::arch::aarch64::*;

    let (mut low_acc, mut high_acc) = (vdupq_n_f64(0.0), vdupq_n_f64(0.0));
    let mut i = 0;
    while i + 4 <= a.len() {
        let (al, ah, bl, bh) = unsafe {
            let va = vld1q_f32(a.as_ptr().add(i));
            let vb = vld1q_f32(b.as_ptr().add(i));
            (
                vcvt_f64_f32(vget_low_f32(va)),
                vcvt_f64_f32(vget_high_f32(va)),
                vcvt_f64_f32(vget_low_f32(vb)),
                vcvt_f64_f32(vget_high_f32(vb)),
            )
        };
        let (low_term, high_term) = if SQUARED {
            let dl = vsubq_f64(al, bl);
            let dh = vsubq_f64(ah, bh);
            (vmulq_f64(dl, dl), vmulq_f64(dh, dh))
        } else {
            (vmulq_f64(al, bl), vmulq_f64(ah, bh))
        };
        low_acc = vaddq_f64(low_acc, low_term);
        high_acc = vaddq_f64(high_acc, high_term);
        i += 4;
    }
    let (mut low, mut high) = ([0f64; 2], [0f64; 2]);
    unsafe {
        vst1q_f64(low.as_mut_ptr(), low_acc);
        vst1q_f64(high.as_mut_ptr(), high_acc);
    }
    let mut total = low.into_iter().chain(high).sum::<f64>();
    while i < a.len() {
        let x = f64::from(a[i]);
        let y = f64::from(b[i]);
        if SQUARED {
            let d = x - y;
            total += d * d;
        } else {
            total += x * y;
        }
        i += 1;
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    fn next(seed: &mut u64) -> f32 {
        *seed ^= *seed << 13;
        *seed ^= *seed >> 7;
        *seed ^= *seed << 17;
        // Signed, bounded, nonzero-ish values; deterministic without rand dep.
        (((*seed >> 17) as u32) as f64 / (u32::MAX as f64) * 2.0 - 1.0) as f32
    }

    fn near(x: f64, y: f64, absolute_scale: f64) {
        // Relative accumulation tolerance, including near-cancellation.
        let tolerance = 1.0e-10 * absolute_scale.max(1.0) + 1.0e-10;
        assert!(
            (x - y).abs() <= tolerance,
            "SIMD differential: lhs={x:e}, rhs={y:e}, bound={tolerance:e}"
        );
    }

    #[test]
    fn scalar_and_selected_backend_agree_for_dimensions_and_tails() {
        let dims = [
            1, 2, 3, 4, 7, 8, 9, 15, 16, 17, 31, 32, 33, 63, 64, 65, 127, 128, 129, 383, 384, 385,
            767, 768, 1536,
        ];
        let mut seed = 0x9e37_79b9_7f4a_7c15u64;
        for dim in dims {
            for _case in 0..32 {
                let a: Vec<f32> = (0..dim).map(|_| next(&mut seed)).collect();
                let b: Vec<f32> = (0..dim).map(|_| next(&mut seed)).collect();
                let scale_dot = a
                    .iter()
                    .zip(&b)
                    .map(|(&x, &y)| f64::from(x * y).abs())
                    .sum();
                let scale_l2 = a
                    .iter()
                    .zip(&b)
                    .map(|(&x, &y)| {
                        let d = f64::from(x) - f64::from(y);
                        d * d
                    })
                    .sum();
                near(
                    raw_sum::<false>(&a, &b),
                    scalar_sum::<false>(&a, &b),
                    scale_dot,
                );
                near(
                    raw_sum::<true>(&a, &b),
                    scalar_sum::<true>(&a, &b),
                    scale_l2,
                );
                for metric in [Metric::SquaredL2, Metric::Cosine, Metric::NegativeDot] {
                    let selected = score(&a, &b, metric).unwrap();
                    let reference = scalar_score(&a, &b, metric).unwrap();
                    assert!(
                        (f64::from(selected) - f64::from(reference)).abs()
                            <= 2.0e-6 * f64::from(reference.abs()).max(1.0),
                        "metric={metric:?} dimension={dim} selected={selected} ref={reference}"
                    );
                }
            }
        }
    }

    #[test]
    fn scalar_and_arch_intrinsics_are_compared_directly_when_available() {
        let a: Vec<_> = (0..257).map(|i| (i as f32 * 0.41).sin()).collect();
        let b: Vec<_> = (0..257).map(|i| (i as f32 * 0.73).cos()).collect();
        #[cfg(target_arch = "x86_64")]
        if std::is_x86_feature_detected!("avx2") {
            near(
                unsafe { avx2_sum::<true>(&a, &b) },
                scalar_sum::<true>(&a, &b),
                500.0,
            );
            near(
                unsafe { avx2_sum::<false>(&a, &b) },
                scalar_sum::<false>(&a, &b),
                500.0,
            );
        }
        #[cfg(target_arch = "aarch64")]
        if std::arch::is_aarch64_feature_detected!("neon") {
            near(
                unsafe { neon_sum::<true>(&a, &b) },
                scalar_sum::<true>(&a, &b),
                500.0,
            );
            near(
                unsafe { neon_sum::<false>(&a, &b) },
                scalar_sum::<false>(&a, &b),
                500.0,
            );
        }
        assert!(score(&a, &b, Metric::SquaredL2).is_ok());
    }

    #[test]
    fn reference_metric_values_and_input_failures() {
        assert_eq!(squared_l2(&[1.0, 2.0], &[3.0, 4.0]), Ok(8.0));
        assert_eq!(dot(&[1.0, 2.0], &[3.0, 4.0]), Ok(11.0));
        assert_eq!(cosine_distance(&[1.0, 0.0], &[1.0, 0.0]), Ok(0.0));
        assert_eq!(cosine_distance(&[1.0, 0.0], &[-1.0, 0.0]), Ok(2.0));
        assert_eq!(score(&[1.0], &[3.0], Metric::NegativeDot), Ok(-3.0));
        assert!(matches!(
            squared_l2(&[1.0], &[1.0, 2.0]),
            Err(SampoError::DimensionMismatch { .. })
        ));
        assert!(matches!(
            dot(&[], &[]),
            Err(SampoError::InvalidConfiguration(_))
        ));
        assert_eq!(dot(&[f32::NAN], &[1.0]), Err(SampoError::NonFiniteInput));
        assert_eq!(
            dot(&[f32::INFINITY], &[1.0]),
            Err(SampoError::NonFiniteInput)
        );
        assert!(matches!(
            cosine_distance(&[0.0, 0.0], &[1.0, 0.0]),
            Err(SampoError::InvalidConfiguration(_))
        ));
        assert!(matches!(
            squared_l2(&[f32::MAX], &[-f32::MAX]),
            Err(SampoError::NumericalFailure(_))
        ));
        // f64 SIMD arithmetic avoids overflowing individual f32 products;
        // equal huge positive and negative terms exactly cancel.
        let large = [f32::MAX; 8];
        let alternating = [
            f32::MAX,
            -f32::MAX,
            f32::MAX,
            -f32::MAX,
            f32::MAX,
            -f32::MAX,
            f32::MAX,
            -f32::MAX,
        ];
        assert_eq!(dot(&large, &alternating), Ok(0.0));
    }

    #[test]
    fn finite_extreme_magnitudes_do_not_corrupt_cosine_or_l2() {
        let tiny = [f32::MIN_POSITIVE, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let neg_tiny = [-f32::MIN_POSITIVE, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        assert_eq!(cosine_distance(&tiny, &tiny), Ok(0.0));
        assert_eq!(cosine_distance(&tiny, &neg_tiny), Ok(2.0));

        let huge = [1.0e18f32; 9];
        let zero = [0.0f32; 9];
        let selected = squared_l2(&huge, &zero).unwrap();
        let reference = scalar_score(&huge, &zero, Metric::SquaredL2).unwrap();
        assert!(selected.is_finite());
        assert!(
            (f64::from(selected) - f64::from(reference)).abs() <= f64::from(reference) * 1.0e-6
        );
    }

    #[test]
    fn near_parallel_cosine_does_not_cancel_to_zero() {
        let q = [1.0_f32, 0.0];
        let slightly_tilted = [1.0_f32, 2.0_f32.powi(-30)];
        let expected = 2.0_f64.powi(-61);
        let actual = score_f64(&q, &slightly_tilted, Metric::Cosine).unwrap();
        assert!(actual > 0.0, "near-parallel direction collapsed to zero");
        assert!((actual - expected).abs() <= expected * 1.0e-12);
        assert!(cosine_distance(&q, &slightly_tilted).unwrap() > 0.0);
        assert_eq!(score_f64(&q, &q, Metric::Cosine), Ok(0.0));
        assert_eq!(score_f64(&q, &[-1.0, 0.0], Metric::Cosine), Ok(2.0));
        assert_eq!(
            score_f64(&[3.0, 4.0], &[-6.0, -8.0], Metric::Cosine),
            Ok(2.0)
        );
    }
}
