"use client";

// Rubrique « Contact » du surveillant (menu du profil, en haut à droite). Même contenu que
// l'encadré « Contacts utiles » des pages Accueil et Aujourd'hui : Paramétrages >
// Messages-type > « Contacts utiles (espace surveillant) » (CONTACTS_SURVEILLANT).

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Mail } from "lucide-react";
import { API_ESPACE } from "../../_espace/api";
import { PageLoader, PageHeader, Alert } from "../_ui";
import { EncadreContacts, useContenuContacts } from "../../_espace/contacts";

export default function ContactSurveillantPage() {
  const router = useRouter();
  useEffect(() => {
    if (!sessionStorage.getItem("surveillant_token")) router.replace("/surveillant");
  }, [router]);
  const { html, charge } = useContenuContacts(`${API_ESPACE}/surveillant/contacts`, "surveillant_token");

  if (!charge) return <PageLoader />;

  return (
    <div className="max-w-3xl mx-auto px-4 py-10">
      <PageHeader
        icon={<Mail className="h-6 w-6" />}
        title="Contact"
        subtitle="Une question sur vos surveillances ou un imprévu le jour des oraux ? Contactez la coordination."
      />
      {html ? (
        <EncadreContacts html={html} titre="Contacts utiles" />
      ) : (
        <Alert tone="info">Les coordonnées de la coordination des oraux seront bientôt disponibles ici.</Alert>
      )}
    </div>
  );
}
