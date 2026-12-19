"""Provision the fictitious demo tenants (idempotent: skips existing slugs)."""
import os
import sys

from app.services.provisioning import provision_tenant
from seeds.demo_tenants import TENANTS


def main(admin_url: str) -> None:
    for spec in TENANTS:
        try:
            tid = provision_tenant(admin_url, spec)
            print(f"provisioned {spec['slug']} -> {tid}")
        except ValueError as e:
            print(f"skip: {e}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else os.getenv("MASCOTE_ADMIN_DATABASE_URL", "postgresql:///mascote"))
