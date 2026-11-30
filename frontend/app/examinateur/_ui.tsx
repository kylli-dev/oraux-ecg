"use client";

// Espace examinateur : réutilise les éléments partagés (app/_espace/ui.tsx) avec les
// réglages propres à l'examinateur (jeton, pages publiques, lien de retour).

import { Mail } from "lucide-react";
import { EspaceHeader, PageHeader as BasePageHeader } from "../_espace/ui";

export { RED, PAGE_MIN_H, inputClass, inputStyle, primaryButtonClass, PageLoader, AuthCard, AuthEntete, Alert } from "../_espace/ui";

export function ExaminateurHeader() {
  return (
    <EspaceHeader
      libelle="Espace examinateur"
      base="/examinateur"
      tokenKey="examinateur_token"
      meUrl={`${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8002"}/examinateur/me`}
      pagesPubliques={[
        "/examinateur",
        "/examinateur/mot-de-passe-oublie",
        "/examinateur/reinitialiser-mot-de-passe",
        "/examinateur/code-perdu",
      ]}
      logoEnsae
      onglets={[
        { href: "/examinateur/accueil", label: "Accueil" },
        { href: "/examinateur/planning", label: "Mon planning" },
        { href: "/examinateur/emploi-du-temps", label: "Emploi du temps" },
        { href: "/examinateur/notes", label: "Mes notes" },
        { href: "/examinateur/changer-mot-de-passe", label: "Mot de passe" },
      ]}
      liensProfil={[{ href: "/examinateur/contact", label: "Contact", icon: <Mail /> }]}
    />
  );
}

export function PageHeader(props: Omit<React.ComponentProps<typeof BasePageHeader>, "retourHref">) {
  return <BasePageHeader retourHref="/examinateur/accueil" {...props} />;
}
