//! Shared exact reverse CSR dependency index (World Engine source owner).
//! Input and output domains may differ. No numerical or rendering authority.
//! Affected output order is deterministic for the supplied changed-input order.
const MAX_PORTS: usize = 1_048_576;
const MAX_REFS: usize = 16_000_000;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DependencyError {
    Shape,
    Budget,
}
#[derive(Debug)]
pub struct DependencyIndex {
    offsets: Vec<u32>,
    rows: Vec<u32>,
    outputs: usize,
}
#[derive(Default, Debug)]
pub struct DependencyScratch {
    stamp: Vec<u32>,
    generation: u32,
    dirty: Vec<usize>,
}
impl DependencyIndex {
    pub fn from_csr<I: Copy + TryInto<usize>>(
        inputs: usize,
        ptr: &[I],
        cols: &[I],
    ) -> Result<Self, DependencyError> {
        if ptr.is_empty() {
            return Err(DependencyError::Shape);
        }
        let outputs = ptr.len() - 1;
        if inputs > MAX_PORTS || outputs > MAX_PORTS || cols.len() > MAX_REFS {
            return Err(DependencyError::Budget);
        }
        let convert = |v: I| v.try_into().map_err(|_| DependencyError::Shape);
        let mut prior = 0;
        for (i, &p) in ptr.iter().enumerate() {
            let p = convert(p)?;
            if (i == 0 && p != 0) || p < prior || p > cols.len() {
                return Err(DependencyError::Shape);
            }
            prior = p;
        }
        if prior != cols.len() {
            return Err(DependencyError::Shape);
        }
        let mut offsets = vec![0u32; inputs + 1];
        if cols.is_empty() {
            return Ok(Self {
                offsets,
                rows: Vec::new(),
                outputs,
            });
        }
        for &c in cols {
            let c = convert(c)?;
            if c >= inputs {
                return Err(DependencyError::Shape);
            }
            offsets[c + 1] += 1;
        }
        for i in 1..=inputs {
            offsets[i] += offsets[i - 1]
        }
        let mut rows = vec![0u32; cols.len()];
        for row in 0..outputs {
            let start = convert(ptr[row])?;
            let end = convert(ptr[row + 1])?;
            for &c in &cols[start..end] {
                let c = convert(c)?;
                rows[offsets[c] as usize] = row as u32;
                offsets[c] += 1;
            }
        }
        // Each write cursor now equals the original end of that column.
        // Shift them back to recover the exact prefix offsets in place.
        // No second inputs-sized cursor allocation is needed.
        offsets.copy_within(..inputs, 1);
        offsets[0] = 0;
        Ok(Self {
            offsets,
            rows,
            outputs,
        })
    }
    pub fn inputs(&self) -> usize {
        self.offsets.len() - 1
    }
    pub fn outputs(&self) -> usize {
        self.outputs
    }
    pub fn references(&self) -> usize {
        self.rows.len()
    }
    /// All input IDs are preflighted before mutating scratch. Generation
    /// stamps avoid clearing all outputs for sparse updates.
    pub fn affected<'a>(
        &self,
        changed: &[usize],
        scratch: &'a mut DependencyScratch,
    ) -> Result<&'a [usize], DependencyError> {
        if changed.iter().any(|&i| i >= self.inputs()) {
            return Err(DependencyError::Shape);
        }
        if scratch.stamp.len() != self.outputs {
            scratch.stamp = vec![0; self.outputs];
            scratch.generation = 0
        }
        scratch.generation = scratch.generation.wrapping_add(1);
        if scratch.generation == 0 {
            scratch.stamp.fill(0);
            scratch.generation = 1;
        }
        scratch.dirty.clear();
        for &i in changed {
            for &row in &self.rows[self.offsets[i] as usize..self.offsets[i + 1] as usize] {
                let r = row as usize;
                if scratch.stamp[r] != scratch.generation {
                    scratch.stamp[r] = scratch.generation;
                    scratch.dirty.push(r)
                }
            }
        }
        Ok(&scratch.dirty)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rectangular_graph_exact_and_scratch_reuse() {
        let mut scratch = DependencyScratch::default();
        for inputs in [0, 1, 7, 64, 257] {
            for outputs in [0, 1, 13, 129] {
                let mut ptr = vec![0usize];
                let mut cols = Vec::new();
                for r in 0..outputs {
                    for c in 0..inputs {
                        if (r * 13 + c * 7) % 17 == 0 {
                            cols.push(c)
                        }
                    }
                    ptr.push(cols.len())
                }
                let index = DependencyIndex::from_csr(inputs, &ptr, &cols).unwrap();
                assert_eq!(
                    (index.inputs(), index.outputs(), index.references()),
                    (inputs, outputs, cols.len())
                );
                for seed in 0..32 {
                    let changed: Vec<_> =
                        (0..inputs).filter(|c| (c * 11 + seed) % 31 == 0).collect();
                    let mut dirty = index.affected(&changed, &mut scratch).unwrap().to_vec();
                    dirty.sort_unstable();
                    let expected: Vec<_> = (0..outputs)
                        .filter(|&r| cols[ptr[r]..ptr[r + 1]].iter().any(|c| changed.contains(c)))
                        .collect();
                    assert_eq!(dirty, expected);
                }
            }
        }
    }
    #[test]
    fn exhaustive_ordered_parity_with_duplicates() {
        let mut scratch = DependencyScratch::default();
        for mask in 0u32..4096 {
            let mut ptr = vec![0usize];
            let mut cols = Vec::new();
            for r in 0..4 {
                for c in (0..3).rev() {
                    if mask & (1 << (r * 3 + c)) != 0 {
                        cols.push(c);
                        if (r + c) % 2 == 0 {
                            cols.push(c);
                        }
                    }
                }
                ptr.push(cols.len());
            }
            let index = DependencyIndex::from_csr(3, &ptr, &cols).unwrap();
            for len in 0..=4u32 {
                for seq in 0..3usize.pow(len) {
                    let changed: Vec<_> = (0..len).map(|p| seq / 3usize.pow(p) % 3).collect();
                    let mut expected = Vec::new();
                    for &c in &changed {
                        for r in 0..4 {
                            if cols[ptr[r]..ptr[r + 1]].contains(&c) && !expected.contains(&r) {
                                expected.push(r);
                            }
                        }
                    }
                    assert_eq!(index.affected(&changed, &mut scratch).unwrap(), expected);
                }
            }
            assert_eq!(index.references(), cols.len());
        }
    }
    #[test]
    fn empty_graph_preserves_bounds_and_order() {
        let empty = DependencyIndex::from_csr(MAX_PORTS, &[0usize; 129], &[]).unwrap();
        assert_eq!(
            (empty.inputs(), empty.outputs(), empty.references()),
            (MAX_PORTS, 128, 0)
        );
        assert!(empty.offsets.iter().all(|&offset| offset == 0));
        let mut scratch = DependencyScratch::default();
        assert_eq!(empty.affected(&[MAX_PORTS - 1], &mut scratch).unwrap(), &[]);
        assert_eq!(
            empty.affected(&[MAX_PORTS], &mut scratch),
            Err(DependencyError::Shape)
        );
        assert!(matches!(
            DependencyIndex::from_csr(MAX_PORTS + 1, &[0usize], &[]),
            Err(DependencyError::Budget)
        ));
        assert!(matches!(
            DependencyIndex::from_csr(1, &[0usize, 1], &[]),
            Err(DependencyError::Shape)
        ));
        let zero = DependencyIndex::from_csr(0, &[0usize], &[]).unwrap();
        assert_eq!(
            (zero.inputs(), zero.outputs(), zero.references()),
            (0, 0, 0)
        );
        assert_eq!(zero.affected(&[], &mut scratch).unwrap(), &[]);
    }
    #[test]
    fn invalid_inputs_and_wrap() {
        assert!(matches!(
            DependencyIndex::from_csr(2, &[0u32, 3], &[0, 1]),
            Err(DependencyError::Shape)
        ));
        assert!(matches!(
            DependencyIndex::from_csr(2, &[0u32, 1], &[2]),
            Err(DependencyError::Shape)
        ));
        let index = DependencyIndex::from_csr(3, &[0u32, 2, 3], &[1, 2, 1]).unwrap();
        let mut scratch = DependencyScratch::default();
        assert_eq!(index.affected(&[1, 1], &mut scratch).unwrap(), &[0, 1]);
        assert_eq!(
            index.affected(&[3], &mut scratch),
            Err(DependencyError::Shape)
        );
        scratch.generation = u32::MAX;
        scratch.stamp.fill(1);
        assert_eq!(index.affected(&[2], &mut scratch).unwrap(), &[0]);
    }
}
