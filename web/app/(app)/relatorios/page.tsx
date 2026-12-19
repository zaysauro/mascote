import { PhaseUnavailable } from "@/components/PhaseUnavailable";

export default function Page() {
  return (
    <PhaseUnavailable
      title="Relatórios"
      description="Indicadores e consultas em linguagem natural sobre a operação."
      phase="Fase 5"
      icon="chart"
      planned={["Relatórios gerenciais", "Indicadores operacionais", "Consultas em linguagem natural", "Monitoramento contínuo"]}
    />
  );
}
