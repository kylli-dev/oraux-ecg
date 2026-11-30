"use client";

// Rubrique « Contact » du candidat (menu du profil, en haut à droite). Contenu éditable dans
// l'admin : Paramétrages > Messages-type > « Contact (espace candidat) » (CONTACTS_CANDIDAT).

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Mail } from "lucide-react";
import { PageLoader, PageHeader, Alert } from "../_ui";
import { EncadreContacts, useContenuContacts } from "../../_espace/contacts";

const API_BASE = process.env.NEXT_PUBLIC_PORTAL_API_URL ?? "http://localhost:8000";

export default function ContactCandidatPage() {
  const router = useRouter();
  useEffect(() => {
    if (!sessionStorage.getItem("candidat_token")) router.replace("/candidat");
  }, [router]);
  const { html, charge } = useContenuContacts(`${API_BASE}/portal/contacts`, "candidat_token");

  if (!charge) return <PageLoader />;

  return (
    <div className="max-w-3xl mx-auto px-4 py-10">
      <PageHeader
        icon={<Mail className="h-6 w-6" />}
        title="Contact"
        subtitle="Une question sur vos oraux ou une information à corriger ? Contactez le service des admissions."
      />
      {html ? (
        <EncadreContacts html={html} titre="Service des admissions" />
      ) : (
        <Alert tone="info">Les coordonnées du service des admissions seront bientôt disponibles ici.</Alert>
      )}
    </div>
  );
}
