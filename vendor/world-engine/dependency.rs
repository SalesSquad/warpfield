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
    reachable: usize,
}
#[derive(Default, Debug)]
pub struct DependencyScratch {
    stamp: Vec<u32>,
    generation: u32,
    dirty: Vec<usize>,
    // Lazily allocated only for large unordered (possibly repeated) batches.
    input_stamp: Vec<u32>,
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
        let mut reachable = 0;
        for (i, &p) in ptr.iter().enumerate() {
            let p = convert(p)?;
            if (i == 0 && p != 0) || p < prior || p > cols.len() {
                return Err(DependencyError::Shape);
            }
            reachable += usize::from(p > prior);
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
                reachable,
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
            reachable,
        })
    }
    /// Build a canonical reverse index directly from (input, output) edges.
    /// Unlike `from_csr`, this constructor deduplicates references. Rows for
    /// each input are sorted; no global sort or per-input allocation is needed.
    pub fn from_edges(
        inputs: usize,
        outputs: usize,
        edges: &[(u32, u32)],
    ) -> Result<Self, DependencyError> {
        if inputs > MAX_PORTS || outputs > MAX_PORTS || edges.len() > MAX_REFS {
            return Err(DependencyError::Budget);
        }
        let mut offsets = vec![0u32; inputs + 1];
        if edges.is_empty() {
            return Ok(Self {
                offsets,
                rows: Vec::new(),
                outputs,
                reachable: 0,
            });
        }
        // Temporary bitset counts unique referenced outputs (including when
        // the domain has isolated outputs). No retained topology allocation.
        let mut seen_outputs = vec![0u64; outputs.div_ceil(64)];
        let mut reachable = 0;
        for &(input, output) in edges {
            if input as usize >= inputs || output as usize >= outputs {
                return Err(DependencyError::Shape);
            }
            offsets[input as usize + 1] += 1;
            let output = output as usize;
            let word = &mut seen_outputs[output / 64];
            let bit = 1u64 << (output % 64);
            reachable += usize::from(*word & bit == 0);
            *word |= bit;
        }
        drop(seen_outputs);
        for i in 1..=inputs {
            offsets[i] += offsets[i - 1];
        }
        let mut rows = vec![0u32; edges.len()];
        for &(input, output) in edges {
            let cursor = &mut offsets[input as usize];
            rows[*cursor as usize] = output;
            *cursor += 1;
        }
        offsets.copy_within(..inputs, 1);
        offsets[0] = 0;
        // Compact each sorted bucket in place. The write cursor never
        // exceeds the read cursor, so later buckets are still intact.
        let mut start = 0;
        let mut written = 0;
        for end in offsets.iter_mut().skip(1) {
            let stop = *end as usize;
            rows[start..stop].sort_unstable();
            let mut previous = None;
            for read in start..stop {
                let row = rows[read];
                if previous != Some(row) {
                    rows[written] = row;
                    written += 1;
                    previous = Some(row);
                }
            }
            *end = written as u32;
            start = stop;
        }
        rows.truncate(written);
        if written < rows.capacity() / 2 {
            rows.shrink_to_fit();
        }
        Ok(Self {
            offsets,
            rows,
            outputs,
            reachable,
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
    /// Borrow the exact reverse CSR row IDs for one input. Duplicate references
    /// are retained; rows are in nondecreasing output order. Out-of-domain
    /// inputs return None. Consumers own transitive traversal and revisions.
    #[inline]
    pub fn dependents(&self, input: usize) -> Option<&[u32]> {
        if input >= self.inputs() {
            return None;
        }
        Some(&self.rows[self.offsets[input] as usize..self.offsets[input + 1] as usize])
    }
    /// All input IDs are preflighted before mutating scratch. Generation
    /// stamps avoid clearing all outputs for sparse updates.
    pub fn affected<'a>(
        &self,
        changed: &[usize],
        scratch: &'a mut DependencyScratch,
    ) -> Result<&'a [usize], DependencyError> {
        // A single reverse CSR bucket is sorted by output in both constructors.
        // Deduplicate adjacent references directly: no domain-sized stamp table,
        // generation advance or unrelated input scratch allocation is needed.
        match changed {
            [] => {
                scratch.dirty.clear();
                return Ok(&scratch.dirty);
            }
            [input] => {
                let rows = self.dependents(*input).ok_or(DependencyError::Shape)?;
                scratch.dirty.clear();
                let mut previous = None;
                for &row in rows {
                    if previous != Some(row) {
                        scratch.dirty.push(row as usize);
                        previous = Some(row);
                    }
                }
                return Ok(&scratch.dirty);
            }
            _ => {}
        }
        if changed.iter().any(|&i| i >= self.inputs()) {
            return Err(DependencyError::Shape);
        }
        if scratch.stamp.len() != self.outputs {
            scratch.stamp = vec![0; self.outputs];
            scratch.generation = 0;
            scratch.input_stamp.clear();
        }
        scratch.generation = scratch.generation.wrapping_add(1);
        if scratch.generation == 0 {
            scratch.stamp.fill(0);
            scratch.input_stamp.fill(0);
            scratch.generation = 1;
        }
        scratch.dirty.clear();
        if self.reachable == 0 {
            return Ok(&scratch.dirty);
        }
        // Ordered unique edits are the common consumer path. Large unordered
        // batches need at most one bucket traversal per distinct input. The
        // result retains original first-encounter order, not sorted input order.
        let dedup = changed.len() >= 32 && !changed.is_sorted_by(|a, b| a < b);
        if dedup && scratch.input_stamp.len() != self.inputs() {
            scratch.input_stamp = vec![0; self.inputs()];
        }
        for &i in changed {
            if dedup {
                if scratch.input_stamp[i] == scratch.generation {
                    continue;
                }
                scratch.input_stamp[i] = scratch.generation;
            }
            for &row in &self.rows[self.offsets[i] as usize..self.offsets[i + 1] as usize] {
                let r = row as usize;
                if scratch.stamp[r] != scratch.generation {
                    scratch.stamp[r] = scratch.generation;
                    scratch.dirty.push(r)
                }
            }
            // Every referenced output has appeared. Remaining buckets cannot
            // change membership or first-encounter order (isolated outputs
            // are not included in the ceiling). Input validation was complete.
            if scratch.dirty.len() == self.reachable {
                break;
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
    fn borrowed_dependents_match_ordered_rectangular_reference() {
        for mask in 0u32..4096 {
            let mut ptr = vec![0usize];
            let mut cols = Vec::new();
            for row in 0..4 {
                for input in (0..3).rev() {
                    if mask & (1 << (row * 3 + input)) != 0 {
                        cols.push(input);
                        if (row + input) % 2 == 0 {
                            cols.push(input);
                        }
                    }
                }
                ptr.push(cols.len());
            }
            let index = DependencyIndex::from_csr(3, &ptr, &cols).unwrap();
            for input in 0..3 {
                let expected: Vec<u32> = (0..4)
                    .flat_map(|row| {
                        cols[ptr[row]..ptr[row + 1]]
                            .iter()
                            .filter(move |&&col| col == input)
                            .map(move |_| row as u32)
                    })
                    .collect();
                assert_eq!(index.dependents(input), Some(expected.as_slice()));
            }
            assert_eq!(index.dependents(3), None);
            assert_eq!(index.dependents(usize::MAX), None);
        }
        let empty = DependencyIndex::from_csr(1, &[0usize], &[]).unwrap();
        assert_eq!(empty.dependents(0), Some([].as_slice()));
    }
    #[test]
    fn edge_constructor_matches_canonical_rectangular_csr() {
        for mask in 0u32..4096 {
            let mut edges = Vec::new();
            let mut ptr = vec![0usize];
            let mut cols = Vec::new();
            for row in 0..4 {
                for input in 0..3 {
                    if mask & (1 << (row * 3 + input)) != 0 {
                        edges.push((input as u32, row as u32));
                        edges.push((input as u32, row as u32));
                        cols.push(input);
                    }
                }
                ptr.push(cols.len());
            }
            edges.reverse();
            let a = DependencyIndex::from_edges(3, 4, &edges).unwrap();
            let b = DependencyIndex::from_csr(3, &ptr, &cols).unwrap();
            assert_eq!(a.references(), b.references());
            for input in 0..3 {
                assert_eq!(a.dependents(input), b.dependents(input));
            }
            let mut scratch_a = DependencyScratch::default();
            let mut scratch_b = DependencyScratch::default();
            for changed in [&[][..], &[2, 0], &[1, 1, 2, 0]] {
                assert_eq!(
                    a.affected(changed, &mut scratch_a).unwrap(),
                    b.affected(changed, &mut scratch_b).unwrap()
                );
            }
        }
        let empty = DependencyIndex::from_edges(0, 0, &[]).unwrap();
        assert_eq!(empty.references(), 0);
        assert!(matches!(
            DependencyIndex::from_edges(1, 2, &[(1, 0)]),
            Err(DependencyError::Shape)
        ));
        assert!(matches!(
            DependencyIndex::from_edges(1, 2, &[(0, 2)]),
            Err(DependencyError::Shape)
        ));
        assert!(matches!(
            DependencyIndex::from_edges(MAX_PORTS + 1, 0, &[]),
            Err(DependencyError::Budget)
        ));
        assert!(matches!(
            DependencyIndex::from_edges(0, MAX_PORTS + 1, &[]),
            Err(DependencyError::Budget)
        ));
    }
    #[test]
    fn singleton_fast_path_preserves_order_and_lazy_scratch() {
        let graph =
            DependencyIndex::from_csr(4, &[0usize, 3, 3, 4, 6], &[1, 1, 2, 1, 2, 1]).unwrap();
        let mut scratch = DependencyScratch::default();
        assert_eq!(graph.affected(&[], &mut scratch).unwrap(), []);
        assert_eq!(graph.affected(&[1], &mut scratch).unwrap(), [0, 2, 3]);
        assert!(scratch.stamp.is_empty());
        assert!(scratch.input_stamp.is_empty());
        assert_eq!(scratch.generation, 0);
        assert_eq!(
            graph.affected(&[4], &mut scratch),
            Err(DependencyError::Shape)
        );
        assert_eq!(scratch.dirty, [0, 2, 3]);
        assert_eq!(graph.affected(&[2, 1], &mut scratch).unwrap(), [0, 3, 2]);
        let generation = scratch.generation;
        assert_eq!(graph.affected(&[3], &mut scratch).unwrap(), []);
        assert_eq!(scratch.generation, generation);
        assert_eq!(graph.affected(&[1, 2], &mut scratch).unwrap(), [0, 2, 3]);
        scratch.generation = u32::MAX;
        scratch.stamp.fill(1);
        assert_eq!(graph.affected(&[1], &mut scratch).unwrap(), [0, 2, 3]);
        assert_eq!(graph.affected(&[2, 1], &mut scratch).unwrap(), [0, 3, 2]);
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

#[cfg(test)]
mod saturation_tests {
    use super::*;
    #[test]
    fn saturated_and_duplicate_batches_match_independent_order() {
        let mut scratch = DependencyScratch::default();
        let mut rng = 7u64;
        for family in 0..96 {
            let inputs = 13 + family % 11;
            let outputs = 27 + family % 13;
            let mut edges = Vec::new();
            let mut ptr = vec![0usize];
            let mut cols = Vec::new();
            for row in 0..outputs {
                for input in 0..inputs {
                    rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1);
                    if row + 1 < outputs && (rng >> 32) % 5 == 0 {
                        edges.push((input as u32, row as u32));
                        cols.push(input);
                        if input % 3 == 0 {
                            edges.push((input as u32, row as u32));
                            cols.push(input);
                        }
                    }
                }
                ptr.push(cols.len());
            }
            let a = DependencyIndex::from_csr(inputs, &ptr, &cols).unwrap();
            let b = DependencyIndex::from_edges(inputs, outputs, &edges).unwrap();
            for k in 0..256 {
                let mut changed = Vec::new();
                for _ in 0..(k % 100) {
                    rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1);
                    changed.push((rng >> 32) as usize % inputs);
                }
                let mut expected = Vec::new();
                let mut seen = vec![false; outputs];
                for &i in &changed {
                    for row in 0..outputs {
                        if !seen[row] && cols[ptr[row]..ptr[row + 1]].contains(&i) {
                            seen[row] = true;
                            expected.push(row);
                        }
                    }
                }
                assert_eq!(a.affected(&changed, &mut scratch).unwrap(), expected);
                assert_eq!(b.affected(&changed, &mut scratch).unwrap(), expected);
            }
        }
    }
    #[test]
    fn repeated_root_wrap_and_invalid_tail_preserve_contract() {
        let g = DependencyIndex::from_edges(3, 5, &[(0, 1), (0, 3), (1, 2)]).unwrap();
        let mut s = DependencyScratch::default();
        let mut roots = vec![0; 100_000];
        roots.push(1);
        assert_eq!(g.affected(&roots, &mut s).unwrap(), [1, 3, 2]);
        s.generation = u32::MAX;
        s.stamp.fill(1);
        s.input_stamp.fill(1);
        assert_eq!(g.affected(&roots, &mut s).unwrap(), [1, 3, 2]);
        roots.push(3);
        assert_eq!(g.affected(&roots, &mut s), Err(DependencyError::Shape));
        let h = DependencyIndex::from_edges(3, 6, &[(1, 5)]).unwrap();
        roots.pop();
        assert_eq!(h.affected(&roots, &mut s).unwrap(), [5]);
        assert_eq!(g.affected(&roots, &mut s).unwrap(), [1, 3, 2]);
    }
}
