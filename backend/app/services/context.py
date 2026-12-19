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


def load_principal(conn, tenant_id, user_id, session_id=None) -> Principal | None:
    u = conn.execute(
        """SELECT u.id, u.name, u.email, u.department_id, u.is_active,
                  coalesce(array_agg(DISTINCT r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS roles,
                  coalesce(array_agg(DISTINCT p) FILTER (WHERE p IS NOT NULL), '{}') AS permissions
           FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN roles r ON r.id = ur.role_id
           LEFT JOIN LATERAL unnest(r.permissions) p ON true
           WHERE u.id = %s GROUP BY u.id""", (user_id,)).fetchone()
    if not u or not u["is_active"]:
        return None
    return Principal(tenant_id=UUID(str(tenant_id)), user_id=u["id"], name=u["name"], email=u["email"],
                     department_id=u["department_id"], roles=tuple(sorted(u["roles"])),
                     permissions=frozenset(u["permissions"]), session_id=session_id)
