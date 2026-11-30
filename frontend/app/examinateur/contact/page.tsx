"use client";

// Rubrique « Contact » de l'examinateur (menu du profil, en haut à droite). Contenu éditable
// dans l'admin : Paramétrages > Messages-type > « Contact (espace examinateur) »
// (CONTACTS_EXAMINATEUR).

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Mail } from "lucide-react";
import { PageLoader, PageHeader, Alert } from "../_ui";
import { EncadreContacts, useContenuContacts } from "../../_espace/contacts";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8002";

export default function ContactExaminateurPage() {
  const router = useRouter();
  useEffect(() => {
    if (!sessionStorage.getItem("examinateur_token")) router.replace("/examinateur");
  }, [router]);
  const { html, charge } = useContenuContacts(`${API}/examinateur/contacts`, "examinateur_token");

  if (!charge) return <PageLoader />;

  return (
    <div className="max-w-3xl mx-auto px-4 py-10">
      <PageHeader
        icon={<Mail className="h-6 w-6" />}
        title="Contact"
        subtitle="Une question sur votre planning, vos notes ou le déroulement des oraux ? Contactez la coordination."
      />
      {html ? (
        <EncadreContacts html={html} titre="Coordination des oraux" />
      ) : (
        <Alert tone="info">Les coordonnées de la coordination des oraux seront bientôt disponibles ici.</Alert>
      )}
    </div>
  );
}
