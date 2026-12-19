import { PhaseUnavailable } from "@/components/PhaseUnavailable";

export default function Page() {
  return (
    <PhaseUnavailable
      title="Automações"
      description="Rotinas, agendamentos e gatilhos executados pelos agentes."
      phase="Fase 4"
      icon="zap"
      planned={["Rotinas recorrentes", "Agendamentos", "Gatilhos por evento", "Execução com aprovação"]}
    />
  );
}
