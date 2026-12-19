import { PhaseUnavailable } from "@/components/PhaseUnavailable";

export default function Page() {
  return (
    <PhaseUnavailable
      title="Notificações"
      description="Alertas e mensagens enviadas pelos agentes."
      phase="Fase 4"
      icon="bell"
      planned={["Central de notificações", "Canais (e-mail, WhatsApp)", "Preferências por usuário"]}
    />
  );
}
