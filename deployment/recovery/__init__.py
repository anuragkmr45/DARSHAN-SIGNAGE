"""External-sidecar restore evidence admission; no backup or lifecycle engine."""
from .evidence import prepare_unsigned_evidence, verify_evidence

__all__ = ['prepare_unsigned_evidence', 'verify_evidence']
