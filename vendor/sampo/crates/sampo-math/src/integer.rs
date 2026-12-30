//! Checked integer kernels. For up to 4096 terms, i16 × i32 fits i64
//! (absolute sum <= 2^58); i32 × i32 requires i128 (<= 2^74).
use crate::{MAX_DIMENSION, Result, SampoError};

fn validate(n: usize, q: usize) -> Result<()> {
    if n == 0 || n > MAX_DIMENSION {
        return Err(SampoError::InvalidConfiguration(
            "invalid integer dot dimension",
        ));
    }
    if n != q {
        return Err(SampoError::DimensionMismatch {
            expected: n,
            got: q,
        });
    }
    Ok(())
}

pub fn dot_i32(a: &[i32], b: &[i32]) -> Result<i128> {
    validate(a.len(), b.len())?;
    Ok(a.iter()
        .zip(b)
        .map(|(&x, &y)| i128::from(x) * i128::from(y))
        .sum())
}

pub fn dot_i8(a: &[i8], b: &[i32]) -> Result<i64> {
    validate(a.len(), b.len())?;
    #[cfg(target_arch = "x86_64")]
    if std::arch::is_x86_feature_detected!("avx2") {
        // SAFETY: runtime feature check and matching validated slice lengths.
        return Ok(unsafe { x86::dot8(a, b) });
    }
    Ok(a.iter().zip(b).fold(0i64, |s, (&x, &y)| {
        s.wrapping_add(i64::from(x) * i64::from(y))
    }))
}

/// Exact signed byte pair dot. At most 4096 terms, each at most 16384 in
/// absolute magnitude: every intermediate and the total fit in i32.
pub fn dot_i8_pair(a: &[i8], b: &[i8]) -> Result<i32> {
    validate(a.len(), b.len())?;
    #[cfg(target_arch = "x86_64")]
    if std::arch::is_x86_feature_detected!("avx2") {
        // SAFETY: matching validated slice lengths, AVX2 runtime check.
        return Ok(unsafe { x86::dot_pair(a, b) });
    }
    Ok(a.iter()
        .zip(b)
        .map(|(&x, &y)| i32::from(x) * i32::from(y))
        .sum())
}

pub fn dot_i16(a: &[i16], b: &[i32]) -> Result<i64> {
    validate(a.len(), b.len())?;
    #[cfg(target_arch = "x86_64")]
    if std::arch::is_x86_feature_detected!("avx2") {
        // SAFETY: runtime feature check and matching validated slice lengths.
        return Ok(unsafe { x86::dot16(a, b) });
    }
    Ok(a.iter().zip(b).fold(0i64, |s, (&x, &y)| {
        s.wrapping_add(i64::from(x) * i64::from(y))
    }))
}

#[cfg(target_arch = "x86_64")]
mod x86 {
    use std::arch::x86_64::*;

    // AVX2 signed 32x32->64 multiplication operates on even dwords.
    // Shift odd dwords into even slots for the second independent accumulator.
    #[target_feature(enable = "avx2")]
    unsafe fn accumulate(a: __m256i, b: __m256i, even: &mut __m256i, odd: &mut __m256i) {
        *even = _mm256_add_epi64(*even, _mm256_mul_epi32(a, b));
        *odd = _mm256_add_epi64(
            *odd,
            _mm256_mul_epi32(_mm256_srli_epi64::<32>(a), _mm256_srli_epi64::<32>(b)),
        );
    }

    #[target_feature(enable = "avx2")]
    unsafe fn finish(even: __m256i, odd: __m256i) -> i64 {
        let mut lanes = [0i64; 4];
        // SAFETY: four writable i64 slots; unaligned store.
        unsafe {
            _mm256_storeu_si256(lanes.as_mut_ptr().cast(), _mm256_add_epi64(even, odd));
        }
        lanes.into_iter().sum()
    }

    #[target_feature(enable = "avx2")]
    pub(super) unsafe fn dot8(a: &[i8], b: &[i32]) -> i64 {
        let mut even = _mm256_setzero_si256();
        let mut odd = even;
        let n = a.len() / 8 * 8;
        for i in (0..n).step_by(8) {
            // SAFETY: n is rounded down; exactly 8 bytes and 8 i32s are available.
            unsafe {
                let x = _mm256_cvtepi8_epi32(_mm_loadl_epi64(a.as_ptr().add(i).cast()));
                let y = _mm256_loadu_si256(b.as_ptr().add(i).cast());
                accumulate(x, y, &mut even, &mut odd);
            }
        }
        let tail = a[n..]
            .iter()
            .zip(&b[n..])
            .map(|(&x, &y)| i64::from(x) * i64::from(y))
            .sum::<i64>();
        (unsafe { finish(even, odd) }) + tail
    }

    #[target_feature(enable = "avx2")]
    pub(super) unsafe fn dot_pair(a: &[i8], b: &[i8]) -> i32 {
        let mut acc = _mm256_setzero_si256();
        let n = a.len() / 16 * 16;
        for i in (0..n).step_by(16) {
            // SAFETY: both slices have at least sixteen bytes here.
            unsafe {
                let x = _mm256_cvtepi8_epi16(_mm_loadu_si128(a.as_ptr().add(i).cast()));
                let y = _mm256_cvtepi8_epi16(_mm_loadu_si128(b.as_ptr().add(i).cast()));
                acc = _mm256_add_epi32(acc, _mm256_madd_epi16(x, y));
            }
        }
        let mut lanes = [0i32; 8];
        // SAFETY: exactly eight writable i32 slots, unaligned store.
        unsafe { _mm256_storeu_si256(lanes.as_mut_ptr().cast(), acc) };
        lanes.into_iter().sum::<i32>()
            + a[n..]
                .iter()
                .zip(&b[n..])
                .map(|(&x, &y)| i32::from(x) * i32::from(y))
                .sum::<i32>()
    }

    #[target_feature(enable = "avx2")]
    pub(super) unsafe fn dot16(a: &[i16], b: &[i32]) -> i64 {
        let mut even = _mm256_setzero_si256();
        let mut odd = even;
        let n = a.len() / 8 * 8;
        for i in (0..n).step_by(8) {
            // SAFETY: n is rounded down; exactly 8 i16s and 8 i32s available.
            unsafe {
                let x = _mm256_cvtepi16_epi32(_mm_loadu_si128(a.as_ptr().add(i).cast()));
                let y = _mm256_loadu_si256(b.as_ptr().add(i).cast());
                accumulate(x, y, &mut even, &mut odd);
            }
        }
        let tail = a[n..]
            .iter()
            .zip(&b[n..])
            .map(|(&x, &y)| i64::from(x) * i64::from(y))
            .sum::<i64>();
        (unsafe { finish(even, odd) }) + tail
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signed_byte_pair_matches_wide_and_independent_reference() {
        for n in [1, 7, 15, 16, 17, 31, 32, 33, 127, 128, 129, 4095, 4096] {
            for seed in 0..64 {
                let a: Vec<i8> = (0..n)
                    .map(|i| ((i * 17 + seed * 97) % 256) as u8 as i8)
                    .collect();
                let b: Vec<i8> = (0..n)
                    .map(|i| ((i * 113 + seed * 31) % 256) as u8 as i8)
                    .collect();
                let wide: Vec<i32> = b.iter().map(|&v| i32::from(v)).collect();
                let reference: i64 = a
                    .iter()
                    .zip(&b)
                    .map(|(&x, &y)| i64::from(x) * i64::from(y))
                    .sum();
                assert_eq!(i64::from(dot_i8_pair(&a, &b).unwrap()), reference);
                assert_eq!(dot_i8(&a, &wide).unwrap(), reference);
            }
        }
        assert_eq!(
            dot_i8_pair(&[-128; 4096], &[-128; 4096]).unwrap(),
            67_108_864
        );
        assert_eq!(
            dot_i8_pair(&[-128; 4096], &[127; 4096]).unwrap(),
            -66_584_576
        );
        assert!(dot_i8_pair(&[], &[]).is_err());
        assert!(dot_i8_pair(&[1], &[1, 2]).is_err());
        assert!(dot_i8_pair(&[1; 4097], &[1; 4097]).is_err());
    }

    #[test]
    fn extrema_and_unaligned_tails_match_wide_reference() {
        for n in [1, 7, 8, 9, 15, 16, 17, 127, 4095, 4096] {
            let q: Vec<_> = (0..n)
                .map(|i| if i % 3 == 0 { i32::MIN } else { i32::MAX })
                .collect();
            let a: Vec<_> = (0..n)
                .map(|i| if i % 2 == 0 { i16::MIN } else { i16::MAX })
                .collect();
            let b: Vec<_> = (0..n)
                .map(|i| if i % 2 == 0 { i8::MIN } else { i8::MAX })
                .collect();
            let wide: Vec<_> = a.iter().map(|&x| i32::from(x)).collect();
            assert_eq!(
                i128::from(dot_i16(&a, &q).unwrap()),
                dot_i32(&wide, &q).unwrap()
            );
            let wide: Vec<_> = b.iter().map(|&x| i32::from(x)).collect();
            assert_eq!(
                i128::from(dot_i8(&b, &q).unwrap()),
                dot_i32(&wide, &q).unwrap()
            );
        }
        assert!(dot_i8(&[], &[]).is_err());
        assert!(dot_i16(&[1], &[1, 2]).is_err());
        assert!(dot_i32(&vec![1; 4097], &vec![1; 4097]).is_err());
    }
}
