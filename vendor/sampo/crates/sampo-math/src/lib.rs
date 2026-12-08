//! Portable validated mathematical kernels; no storage or runtime dependency.
#![forbid(unsafe_op_in_unsafe_fn)]

use core::fmt;

pub mod distance;
pub mod integer;

/// Shared vector dimension ceiling, preserved from the original MVCC contract.
pub const MAX_DIMENSION: usize = 4096;

/// Errors are explicit; no valid search result contains non-finite scores.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SampoError {
    DimensionMismatch { expected: usize, got: usize },
    NonFiniteInput,
    EmptyTrainingSet,
    InvalidConfiguration(&'static str),
    NumericalFailure(&'static str),
}

impl fmt::Display for SampoError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DimensionMismatch { expected, got } => {
                write!(f, "dimension mismatch: expected {expected}, got {got}")
            }
            Self::NonFiniteInput => f.write_str("non-finite input"),
            Self::EmptyTrainingSet => f.write_str("training set is empty"),
            Self::InvalidConfiguration(message) => write!(f, "invalid configuration: {message}"),
            Self::NumericalFailure(message) => write!(f, "numerical failure: {message}"),
        }
    }
}

impl std::error::Error for SampoError {}

pub type Result<T> = std::result::Result<T, SampoError>;
