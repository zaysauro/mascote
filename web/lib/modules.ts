import type { IconName } from "@/components/Icon";

export interface ModuleDef {
  href: string;
  label: string;
  icon: IconName;
  /** User needs at least one of these permissions. Empty = any authenticated user. */
  anyOf: string[];
  group: "Operação" | "Conhecimento" | "Administração";
}

export const MODULES: ModuleDef[] = [
  { href: "/", label: "Overview", icon: "home", anyOf: [], group: "Operação" },
  { href: "/assistente", label: "Assistente", icon: "chat", anyOf: ["assistant.use"], group: "Operação" },
  { href: "/agentes", label: "Agentes", icon: "bot", anyOf: ["agents.read", "agents.manage"], group: "Operação" },
  { href: "/tarefas", label: "Tarefas", icon: "check", anyOf: ["tasks.read", "tasks.approve", "tasks.create"], group: "Operação" },
  { href: "/automacoes", label: "Automações", icon: "zap", anyOf: ["automations.read", "automations.manage"], group: "Operação" },
  { href: "/notificacoes", label: "Notificações", icon: "bell", anyOf: [], group: "Operação" },
  { href: "/integracoes", label: "Integrações", icon: "plug", anyOf: ["integrations.read", "integrations.manage"], group: "Conhecimento" },
  { href: "/memoria", label: "Memória", icon: "book", anyOf: ["memory.read", "memory.write"], group: "Conhecimento" },
  { href: "/relatorios", label: "Relatórios", icon: "chart", anyOf: ["reports.read", "reports.manage"], group: "Conhecimento" },
  { href: "/primeiros-passos", label: "Primeiros passos", icon: "sparkle", anyOf: ["settings.manage", "users.manage"], group: "Administração" },
  { href: "/usuarios", label: "Usuários", icon: "users", anyOf: ["users.read", "users.manage"], group: "Administração" },
  { href: "/departamentos", label: "Departamentos", icon: "building", anyOf: ["users.read", "users.manage", "departments.manage"], group: "Administração" },
  { href: "/permissoes", label: "Permissões", icon: "shield", anyOf: ["users.read", "users.manage", "roles.manage"], group: "Administração" },
  { href: "/monitoramento", label: "Monitoramento", icon: "clock", anyOf: ["monitoring.read"], group: "Administração" },
  { href: "/auditoria", label: "Auditoria", icon: "list", anyOf: ["audit.read"], group: "Administração" },
  { href: "/white-label", label: "White label", icon: "palette", anyOf: ["settings.manage"], group: "Administração" },
];

export function moduleFor(pathname: string): ModuleDef | undefined {
  if (pathname === "/") return MODULES[0];
  return MODULES.find((m) => m.href !== "/" && (pathname === m.href || pathname.startsWith(m.href + "/")));
}
