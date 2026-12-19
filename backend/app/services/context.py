from dataclasses import dataclass, field
from uuid import UUID


@dataclass(frozen=True)
class Principal:
    tenant_id: UUID
    user_id: UUID
    name: str
    email: str
    department_id: UUID | None
    roles: tuple[str, ...]
    permissions: frozenset[str] = field(default_factory=frozenset)
    session_id: UUID | None = None

    def can(self, perm: str) -> bool:
        return perm in self.permissions
