"use client";

// Espace candidat : réutilise les éléments partagés (app/_espace/ui.tsx) avec les
// réglages propres au candidat (jeton, pages publiques, lien de retour).

import { IdCard, Mail } from "lucide-react";
import { EspaceHeader, PageHeader as BasePageHeader } from "../_espace/ui";

export { RED, PAGE_MIN_H, inputClass, inputStyle, primaryButtonClass, PageLoader, AuthCard, AuthEntete, Alert } from "../_espace/ui";

export function CandidatHeader() {
  return (
    <EspaceHeader
      libelle="Espace candidat"
      base="/candidat"
      tokenKey="candidat_token"
      meUrl={`${process.env.NEXT_PUBLIC_PORTAL_API_URL ?? "http://localhost:8000"}/portal/me`}
      pagesPubliques={["/candidat", "/candidat/mot-de-passe-oublie", "/candidat/reinitialiser-mot-de-passe"]}
      logoEnsae
      onglets={[
        { href: "/candidat/accueil", label: "Accueil" },
        { href: "/candidat/planning", label: "Mes créneaux" },
        { href: "/candidat/notes", label: "Mes notes" },
        { href: "/candidat/liste-attente", label: "Liste d'attente" },
        { href: "/candidat/changer-mot-de-passe", label: "Mot de passe" },
      ]}
      liensProfil={[
        { href: "/candidat/informations", label: "Informations personnelles", icon: <IdCard /> },
        { href: "/candidat/contact", label: "Contact", icon: <Mail /> },
      ]}
    />
  );
}

export function PageHeader(props: Omit<React.ComponentProps<typeof BasePageHeader>, "retourHref">) {
  return <BasePageHeader retourHref="/candidat/accueil" {...props} />;
}
