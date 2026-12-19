import { Card } from "./Card";
import { EmptyState } from "./EmptyState";
import type { IconName } from "./Icon";
import { PageHeader } from "./PageHeader";

/** Honest placeholder for modules whose backend is not built yet. No fake data. */
export function PhaseUnavailable({ title, description, phase, icon, planned }: {
  title: string;
  description: string;
  phase: string;
  icon: IconName;
  planned: string[];
}) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <Card>
        <EmptyState
          icon={icon}
          title={`Disponível na ${phase}`}
          description="Este módulo ainda não está ativo nesta instalação. Nenhum dado é exibido até que o serviço correspondente esteja disponível."
        />
        <div className="mx-auto max-w-md border-t border-line pb-6 pt-4">
          <div className="mb-2 text-center text-xs font-medium uppercase tracking-wider text-subtle">Escopo planejado</div>
          <ul className="space-y-1 text-center text-sm text-muted">
            {planned.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      </Card>
    </>
  );
}
