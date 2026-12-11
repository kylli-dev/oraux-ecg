"""
Emails RAPPEL aux candidats inscrits : J-2 et J-1 à partir de 12 h (heure de Paris).

Pas de planificateur externe : une boucle en tâche de fond (demarrer_boucle_rappels, lancée
au démarrage du serveur) vérifie toutes les 10 minutes s'il y a des rappels dus. Le serveur
Render reste éveillé grâce au ping de /health toutes les 5 minutes ; s'il redémarre après
midi, les rappels du jour partent au passage suivant (jusqu'à minuit).

Chaque rappel est enregistré (RappelEnvoye) AVANT l'envoi : jamais deux fois le même, même
si plusieurs processus tournent. Inscription faite après l'heure du rappel : pas de rappel
si le planning envoie les convocations (le candidat vient de recevoir la sienne) ; sinon le
rappel part au passage suivant — c'est alors le seul email qui lui rappelle son oral.

Variable d'environnement RAPPELS_AUTO=0 : boucle désactivée (rappels non envoyés).
"""
from __future__ import annotations

import os
import threading
import time
from datetime import date, datetime, time as Time, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import BackgroundTasks
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.candidat import Candidat
from app.models.demi_journee import DemiJournee
from app.models.epreuve import Epreuve
from app.models.inscription import Inscription, InscriptionEpreuve
from app.models.planning import Planning
from app.models.rappel_envoye import RappelEnvoye

_PARIS = ZoneInfo("Europe/Paris")
HEURE_RAPPEL = Time(12, 0)
JOURS_RAPPEL = (2, 1)
INTERVALLE_S = 10 * 60


def _utc_naif(dt: datetime) -> datetime:
    """Datetime en UTC sans fuseau (les dates de la base, selon le moteur, en ont ou non)."""
    if dt.tzinfo is None:
        return dt
    return dt.astimezone(timezone.utc).replace(tzinfo=None)


def _convocation_envoyee(db: Session, insc: Inscription) -> bool:
    """Le candidat a-t-il reçu une convocation à l'inscription (option du planning) ?"""
    candidat = db.get(Candidat, insc.candidat_id)
    planning = db.get(Planning, candidat.planning_id) if candidat else None
    return bool(planning and planning.envoyer_convocations)


def rappels_dus(db: Session, maintenant: datetime | None = None) -> list[tuple[Inscription, int]]:
    """(inscription, jours) des rappels à envoyer maintenant et pas encore traités."""
    maintenant = maintenant or datetime.now(tz=_PARIS)
    if maintenant.time() < HEURE_RAPPEL:
        return []
    seuil = _utc_naif(datetime.combine(maintenant.date(), HEURE_RAPPEL, tzinfo=_PARIS))
    dus: list[tuple[Inscription, int]] = []
    for jours in JOURS_RAPPEL:
        jour_oral: date = maintenant.date() + timedelta(days=jours)
        deja = {
            i for (i,) in db.query(RappelEnvoye.inscription_id).filter(RappelEnvoye.jours == jours)
        }
        inscriptions = (
            db.query(Inscription)
            .join(InscriptionEpreuve, InscriptionEpreuve.inscription_id == Inscription.id)
            .join(Epreuve, Epreuve.id == InscriptionEpreuve.epreuve_id)
            .join(DemiJournee, DemiJournee.id == Epreuve.demi_journee_id)
            .filter(Inscription.statut == "ACTIVE", DemiJournee.date == jour_oral)
            .distinct()
            .all()
        )
        for insc in inscriptions:
            if insc.id in deja:
                continue
            if _utc_naif(insc.created_at) >= seuil and _convocation_envoyee(db, insc):
                continue
            dus.append((insc, jours))
    return dus


def envoyer_rappels_dus(db: Session, maintenant: datetime | None = None) -> tuple[int, int]:
    """Envoie les rappels dus. Retourne (envoyés, échecs). Les échecs sont signalés dans la
    cloche admin (une notification par passage)."""
    from app.services.email import email_configure, preparer_rappel, send_email
    from app.services.inscriptions import epreuves_valides

    if not email_configure():
        return 0, 0
    envoyes, echecs = 0, []
    for insc, jours in rappels_dus(db, maintenant):
        # Réservation du rappel : si un autre processus l'a déjà pris, on passe
        db.add(RappelEnvoye(
            inscription_id=insc.id, jours=jours,
            traite_le=datetime.now(timezone.utc).replace(tzinfo=None), envoye=False,
        ))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            continue
        candidat = db.get(Candidat, insc.candidat_id)
        message = preparer_rappel(db, candidat, epreuves_valides(insc), jours)
        if message is None:  # pas d'adresse email : rien à envoyer
            continue
        ok = False
        try:
            ok = send_email(*message)
        except Exception as exc:  # noqa: BLE001
            print(f"[rappels] envoi impossible à {message[0]} : {exc}", flush=True)
        if ok:
            db.query(RappelEnvoye).filter_by(inscription_id=insc.id, jours=jours).update({"envoye": True})
            db.commit()
            envoyes += 1
        else:
            echecs.append(f"{candidat.prenom} {candidat.nom} ({message[0]}) — J-{jours}")
    if echecs:
        from app.services.notifications import notifier_admins
        notifier_admins(
            db, BackgroundTasks(), "RAPPEL",
            f"{len(echecs)} rappel(s) J-2 / J-1 non envoyé(s)",
            "L'envoi a échoué pour : " + " ; ".join(echecs[:20]) + (" ; …" if len(echecs) > 20 else ""),
            envoyer_email=False,
        )
        db.commit()
    if envoyes or echecs:
        print(f"[rappels] {envoyes} envoyé(s), {len(echecs)} échec(s)", flush=True)
    return envoyes, len(echecs)


def _boucle() -> None:
    from app.db.session import SessionLocal

    time.sleep(60)  # laisse l'initialisation de la base se terminer
    while True:
        db = SessionLocal()
        try:
            envoyer_rappels_dus(db)
        except Exception as exc:  # noqa: BLE001
            db.rollback()
            print(f"[rappels] vérification impossible : {exc}", flush=True)
        finally:
            db.close()
        time.sleep(INTERVALLE_S)


def demarrer_boucle_rappels() -> None:
    if os.getenv("RAPPELS_AUTO", "1") == "0":
        print("[rappels] boucle désactivée (RAPPELS_AUTO=0)", flush=True)
        return
    threading.Thread(target=_boucle, name="rappels", daemon=True).start()
