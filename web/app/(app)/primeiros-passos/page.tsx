"use client";

import { OnboardingFull } from "@/components/OnboardingChecklist";
import { PageHeader } from "@/components/PageHeader";

export default function OnboardingPage() {
  return (
    <>
      <PageHeader title="Primeiros passos" description="Etapas para deixar o funcionário digital pronto para a empresa. O progresso é calculado a partir dos dados reais." />
      <OnboardingFull />
    </>
  );
}
