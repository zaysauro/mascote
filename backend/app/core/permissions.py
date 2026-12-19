"""Permission catalog, default roles and autonomy levels. Tenants may create their own roles
from this catalog; the code never references a specific company."""
from enum import IntEnum

PERMISSIONS: dict[str, str] = {
    "assistant.use": "Conversar com assistentes",
    "assistant.executive": "Usar o assistente executivo",
    "agents.read": "Ver agentes",
    "agents.manage": "Configurar agentes",
    "tasks.read": "Ver tarefas",
    "tasks.read_all": "Ver tarefas de todos os departamentos",
    "tasks.create": "Criar tarefas",
    "tasks.approve": "Aprovar operações nível 3",
    "tasks.approve_critical": "Aprovar operações nível 4",
    "memory.read": "Consultar memória organizacional",
    "memory.read_all": "Ler documentos de todos os departamentos",
    "memory.write": "Adicionar/atualizar documentos",
    "users.read": "Ver usuários",
    "users.manage": "Gerenciar usuários",
    "departments.manage": "Gerenciar departamentos",
    "roles.manage": "Gerenciar perfis de acesso",
    "integrations.read": "Ver integrações",
    "integrations.manage": "Configurar integrações",
    "integrations.query": "Consultar sistemas integrados via agentes",
    "metrics.read_all": "Consultar indicadores de toda a empresa",
    "metrics.read_department": "Consultar indicadores do próprio departamento",
    "automations.read": "Ver automações",
    "automations.manage": "Criar e configurar automações",
    "reports.read": "Ver indicadores e relatórios",
    "reports.manage": "Criar indicadores e relatórios",
    "monitoring.read": "Ver monitoramento da plataforma (uso de IA, filas, integrações)",
    "audit.read": "Ver auditoria",
    "settings.manage": "Configurar white label e preferências",
}

DEFAULT_ROLES: dict[str, tuple[str, list[str]]] = {
    "owner": ("Proprietário / administrador", list(PERMISSIONS)),
    "manager": ("Gestor de departamento", [
        "assistant.use", "agents.read", "tasks.read", "tasks.create", "tasks.approve",
        "memory.read", "memory.write", "users.read", "integrations.read", "integrations.query",
        "metrics.read_department", "automations.read", "automations.manage", "reports.read", "reports.manage",
    ]),
    "employee": ("Colaborador", ["assistant.use", "tasks.read", "memory.read"]),
}


class Autonomy(IntEnum):
    READ = 1         # consultar e analisar
    INTERNAL = 2     # criar tarefas/relatórios/registros internos
    IMPACT = 3       # alterar sistemas, mensagens externas -> aprovação por política
    CRITICAL = 4     # exclusões, financeiro, permissões -> confirmação explícita


def approval_permission(level: int) -> str | None:
    if level >= Autonomy.CRITICAL:
        return "tasks.approve_critical"
    if level >= Autonomy.IMPACT:
        return "tasks.approve"
    return None
