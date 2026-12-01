"use client";

// Espace surveillant : réutilise les éléments partagés (app/_espace/ui.tsx) avec les
// réglages propres au surveillant (jeton, pages publiques, lien de retour).

import { API_ESPACE } from "../_espace/api";
import { IdCard, Mail } from "lucide-react";
import { EspaceHeader, PageHeader as BasePageHeader } from "../_espace/ui";

export { RED, PAGE_MIN_H, inputClass, inputStyle, primaryButtonClass, PageLoader, AuthCard, AuthEntete, Alert } from "../_espace/ui";

export function SurveillantHeader() {
  return (
    <EspaceHeader
      libelle="Espace surveillant"
      base="/surveillant"
      tokenKey="surveillant_token"
      meUrl={`${API_ESPACE}/surveillant/me`}
      pagesPubliques={["/surveillant", "/surveillant/mot-de-passe-oublie", "/surveillant/reinitialiser-mot-de-passe"]}
      logoEnsae
      onglets={[
        { href: "/surveillant/accueil", label: "Accueil" },
        { href: "/surveillant/aujourdhui", label: "Aujourd'hui" },
        { href: "/surveillant/planning", label: "Liste & présences" },
        { href: "/surveillant/emploi-du-temps", label: "Emploi du temps" },
        { href: "/surveillant/changer-mot-de-passe", label: "Mot de passe" },
      ]}
      liensProfil={[
        { href: "/surveillant/informations", label: "Informations personnelles", icon: <IdCard /> },
        { href: "/surveillant/contact", label: "Contact", icon: <Mail /> },
      ]}
    />
  );
}

export function PageHeader(props: Omit<React.ComponentProps<typeof BasePageHeader>, "retourHref">) {
  return <BasePageHeader retourHref="/surveillant/accueil" {...props} />;
}
