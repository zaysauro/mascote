"""FICTITIOUS demo tenants for local development and tests. All names, people and numbers are
invented. Demo password (dev only): see DEMO_PASSWORD."""
DEMO_PASSWORD = "mascote-demo-2026"

EXEC_TOOLS = ["get_business_metrics", "list_tasks", "search_memory", "create_task", "send_notification",
              "connector:*"]
MGR_TOOLS = ["get_business_metrics", "list_tasks", "search_memory", "create_task", "connector:*"]


def _metrics(seed: int) -> dict:
    return {
        "Comercial": {"leads_novos_7d": 120 + seed, "leads_sem_atendimento_24h": 9 + seed % 5,
                      "taxa_conversao_pct": 6.4 + seed / 10, "propostas_abertas": 31 + seed},
        "Financeiro": {"contas_a_receber_vencidas": 14 + seed % 3, "inadimplencia_pct": 3.1 + seed / 20,
                       "faturamento_mes_brl": 842000 + seed * 1000},
        "Operações": {"chamados_abertos": 47 - seed % 7, "sla_cumprido_pct": 91.5, "processos_atrasados": 6},
    }


TENANTS = [
    {
        "slug": "aurora", "name": "Aurora Imóveis (fictícia)",
        "branding": {"assistant_name": "Lia", "primary_color": "#7c5cff", "accent_color": "#22d3ee"},
        "departments": ["Comercial", "Financeiro", "Operações"],
        "users": [
            {"email": "owner@aurora.test", "name": "Helena Prado", "password": DEMO_PASSWORD,
             "roles": ["owner"], "job_title": "Diretora-geral"},
            {"email": "comercial@aurora.test", "name": "Rafael Nunes", "password": DEMO_PASSWORD,
             "roles": ["manager"], "department": "Comercial", "manages": "Comercial", "job_title": "Gerente comercial"},
            {"email": "financeiro@aurora.test", "name": "Marina Costa", "password": DEMO_PASSWORD,
             "roles": ["manager"], "department": "Financeiro", "manages": "Financeiro"},
            {"email": "colab@aurora.test", "name": "Tiago Alves", "password": DEMO_PASSWORD,
             "roles": ["employee"], "department": "Operações"},
        ],
        "agents": [
            {"name": "Assistente Executivo", "kind": "executive", "autonomy_level": 2, "tools": EXEC_TOOLS,
             "instructions": "Priorize visão consolidada, riscos e pendências que exigem decisão da diretoria."},
            {"name": "Assistente Comercial", "kind": "manager", "department": "Comercial", "autonomy_level": 2,
             "tools": MGR_TOOLS, "instructions": "Foque em leads, conversão e pendências comerciais."},
            {"name": "Assistente Financeiro", "kind": "manager", "department": "Financeiro", "autonomy_level": 1,
             "tools": MGR_TOOLS},
        ],
        "integrations": [{"kind": "demo_business", "name": "Dados de demonstração",
                          "config": {"dataset": {"period": "últimos 7 dias (fictício)", "metrics": _metrics(3)}}}],
        "documents": [
            {"title": "Política de atendimento de leads",
             "content": "Todo lead deve receber o primeiro contato em até 2 horas úteis. Leads sem atendimento "
                        "por mais de 24 horas devem ser escalados ao gerente comercial."},
            {"title": "Procedimento de cobrança", "department": "Financeiro", "visibility": "department",
             "content": "Contas vencidas há mais de 5 dias recebem lembrete; após 15 dias, contato telefônico. "
                        "Renegociação acima de 10% de desconto exige aprovação da diretoria."},
        ],
        "automations": [
            {"name": "Resumo comercial diário", "created_by": "comercial@aurora.test",
             "description": "Toda manhã de dia útil o Assistente Comercial levanta indicadores e pendências.",
             "trigger": {"type": "schedule", "cron": "0 8 * * 1-5"},
             "action": {"type": "task", "objective": "Levante os indicadores comerciais e as tarefas pendentes do "
                                                     "departamento e produza um resumo objetivo para a gerência."}},
            {"name": "Alerta de tarefa com falha", "created_by": "owner@aurora.test",
             "description": "Avisa a diretoria no painel quando uma tarefa falhar.",
             "trigger": {"type": "event", "event": "task.failed"}, "min_interval_minutes": 15,
             "action": {"type": "notify", "channel": "dashboard", "priority": "high",
                        "title": "Tarefa falhou: {{payload.title}}",
                        "message": "A tarefa \"{{payload.title}}\" falhou: {{payload.error}}",
                        "recipients": {"role": "owner"}}},
        ],
        "indicators": [
            {"name": "Leads novos (7 dias)", "created_by": "comercial@aurora.test", "integration": "Dados de demonstração",
             "capability": "metrics", "path": "Comercial.leads_novos_7d", "unit": "un"},
            {"name": "Leads sem atendimento > 24h", "created_by": "comercial@aurora.test",
             "integration": "Dados de demonstração", "capability": "metrics",
             "path": "Comercial.leads_sem_atendimento_24h", "unit": "un", "direction": "down",
             "alert": {"op": ">", "value": 10}},
            {"name": "Taxa de conversão", "created_by": "comercial@aurora.test", "integration": "Dados de demonstração",
             "capability": "metrics", "path": "Comercial.taxa_conversao_pct", "unit": "%"},
            {"name": "Inadimplência", "created_by": "owner@aurora.test", "integration": "Dados de demonstração",
             "capability": "metrics", "path": "Financeiro.inadimplencia_pct", "unit": "%", "direction": "down",
             "alert": {"op": ">", "value": 5}},
            {"name": "Faturamento do mês", "created_by": "owner@aurora.test", "integration": "Dados de demonstração",
             "capability": "metrics", "path": "Financeiro.faturamento_mes_brl", "unit": "BRL"},
        ],
        "reports": [
            {"name": "Painel comercial", "created_by": "comercial@aurora.test",
             "description": "Funil e atendimento de leads (dados fictícios de demonstração).",
             "indicators": ["Leads novos (7 dias)", "Leads sem atendimento > 24h", "Taxa de conversão"]},
        ],
    },
    {
        "slug": "vertice", "name": "Vértice Logística (fictícia)",
        "branding": {"assistant_name": "Atlas", "primary_color": "#f59e0b", "accent_color": "#10b981"},
        "departments": ["Comercial", "Operações"],
        "users": [
            {"email": "owner@vertice.test", "name": "Carlos Menezes", "password": DEMO_PASSWORD, "roles": ["owner"]},
            {"email": "ops@vertice.test", "name": "Beatriz Lima", "password": DEMO_PASSWORD, "roles": ["manager"],
             "department": "Operações", "manages": "Operações"},
        ],
        "agents": [
            {"name": "Assistente Executivo", "kind": "executive", "autonomy_level": 2, "tools": EXEC_TOOLS},
            {"name": "Assistente de Operações", "kind": "manager", "department": "Operações", "autonomy_level": 2,
             "tools": MGR_TOOLS},
        ],
        "integrations": [{"kind": "demo_business", "name": "Dados de demonstração",
                          "config": {"dataset": {"period": "últimos 7 dias (fictício)", "metrics": _metrics(11)}}}],
        "documents": [
            {"title": "Política de frota", "content": "Veículos passam por revisão a cada 10.000 km. "
                                                      "Segredo interno da Vértice: rota-prioritaria-norte."},
        ],
    },
]
