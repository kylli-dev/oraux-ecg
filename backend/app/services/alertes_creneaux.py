"""
Rappel « Créneaux à compléter » dans la cloche admin (type CRENEAUX_INCOMPLETS).

Pour chaque planning OUVERT, une notification au plus par jour (heure de Paris) quand des
épreuves à venir sont incomplètes (salle, examinateur, surveillant ou planche obligatoire
manquant — la liste de l'écran « Créneaux à compléter ») ET urgentes :
- un candidat y est déjà inscrit (possible avec l'ouverture anticipée, ou une
  inscription par l'admin) ;
- ou elles ont lieu dans les 7 prochains jours.
Pas d'email (cloche seulement) : un rappel quotidien par planning épuiserait le quota Brevo.
Appelé, comme les conflits, à chaque actualisation de la cloche (api/notifications.py) ;
le calcul n'est fait qu'une fois par jour et par planning (mémoire du processus).
"""
from __future__ import annotations

from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import BackgroundTasks
from sqlalchemy import not_, or_
from sqlalchemy.orm import Session

from app.models.demi_journee import DemiJournee
from app.models.epreuve import Epreuve
from app.models.notification_admin import NotificationAdmin
from app.models.planning import Planning
from app.services.notifications import notifier_admins
from app.services.publication import condition_publiable, manques_publication, matieres_sans_planche

TYPE = "CRENEAUX_INCOMPLETS"
HORIZON_JOURS = 7
_PARIS = ZoneInfo("Europe/Paris")
# planning_id → jour (Paris) où il a déjà été examiné
_examine_le: dict[int, date] = {}

_LIBELLES = {"salle": "salle", "examinateur": "examinateur", "surveillant": "surveillant", "planche": "planche"}


def _debut_du_jour_utc(jour: date) -> datetime:
    """Minuit (Paris) de `jour`, en UTC naïf comme NotificationAdmin.created_at."""
    return datetime.combine(jour, time(0, 0), tzinfo=_PARIS).astimezone(timezone.utc).replace(tzinfo=None)


def _date_fr(d: date) -> str:
    jours = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"]
    mois = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
            "septembre", "octobre", "novembre", "décembre"]
    return f"{jours[d.weekday()]} {d.day} {mois[d.month - 1]}"


def bilan_planning(db: Session, planning: Planning, aujourdhui: date) -> dict:
    """Épreuves à venir incomplètes du planning : avec candidat inscrit, et dans l'horizon."""
    sans_planche = matieres_sans_planche(db)
    limite = aujourdhui + timedelta(days=HORIZON_JOURS)
    # Colonnes seules (pas d'objets Epreuve) et épreuves incomplètes seules (filtre SQL),
    # urgentes (candidat inscrit ou dans l'horizon) : sur un gros planning, charger toutes
    # les épreuves à venir en objets complets coûtait des dizaines de Mo à chaque appel
    # (pastille du menu, cloche) et contribuait aux arrêts « mémoire dépassée » de Render.
    rows = (
        db.query(
            Epreuve.candidat_id, Epreuve.matiere, Epreuve.heure_debut,
            Epreuve.salle_id, Epreuve.examinateur_id, Epreuve.examinateur2_id,
            Epreuve.surveillant_id, Epreuve.surveillant2_id, Epreuve.planche_id,
            DemiJournee.date.label("jour"),
        )
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(
            DemiJournee.planning_id == planning.id,
            DemiJournee.date >= aujourdhui,
            Epreuve.statut != "ANNULEE",
            not_(condition_publiable("COMPLETE")),
            or_(Epreuve.candidat_id.isnot(None), DemiJournee.date <= limite),
        )
        .all()
    )
    avec_inscrit, proches, manques = [], [], Counter()
    creneaux_urgents: set = set()  # (jour, matière, heure) — comme les lignes de l'écran
    for e in rows:
        jour = e.jour
        # Liste complète à faire (indépendante de l'ouverture anticipée)
        m = manques_publication(e, sans_planche, exigence="COMPLETE")
        if not m:
            continue
        urgent = False
        if e.candidat_id is not None:
            avec_inscrit.append(jour)
            urgent = True
        if jour <= limite:
            proches.append(jour)
            urgent = True
        if urgent:
            manques.update(m)
            creneaux_urgents.add((jour, e.matiere, e.heure_debut))
    return {"avec_inscrit": avec_inscrit, "proches": proches, "manques": manques,
            "creneaux_urgents": creneaux_urgents}


def compter_creneaux_urgents(db: Session) -> dict:
    """Pastille du menu « Créneaux à compléter » : créneaux urgents par planning ouvert.
    Recalculé à chaque appel (pas de « lu ») : la pastille reste tant qu'ils existent."""
    aujourdhui = datetime.now(tz=_PARIS).date()
    par_planning = {}
    for p in db.query(Planning).filter(Planning.statut == "OUVERT").all():
        n = len(bilan_planning(db, p, aujourdhui)["creneaux_urgents"])
        if n:
            par_planning[p.id] = n
    return {"count": sum(par_planning.values()), "par_planning": par_planning}


def signaler_creneaux_incomplets(db: Session, background_tasks: BackgroundTasks) -> int:
    """Crée les rappels du jour manquants. Retourne le nombre de notifications créées."""
    aujourdhui = datetime.now(tz=_PARIS).date()
    debut = _debut_du_jour_utc(aujourdhui)
    crees = 0
    for p in db.query(Planning).filter(Planning.statut == "OUVERT").all():
        if _examine_le.get(p.id) == aujourdhui:
            continue
        _examine_le[p.id] = aujourdhui
        deja = (
            db.query(NotificationAdmin.id)
            .filter(NotificationAdmin.type == TYPE, NotificationAdmin.planning_id == p.id,
                    NotificationAdmin.created_at >= debut)
            .first()
        )
        if deja:
            continue
        b = bilan_planning(db, p, aujourdhui)
        if not b["avec_inscrit"] and not b["proches"]:
            continue
        phrases = []
        if b["avec_inscrit"]:
            n = len(b["avec_inscrit"])
            phrases.append(f"{n} épreuve{'s' if n > 1 else ''} avec un candidat inscrit "
                           f"{'sont' if n > 1 else 'est'} incomplète{'s' if n > 1 else ''}")
        if b["proches"]:
            n = len(b["proches"])
            phrases.append(f"{n} épreuve{'s' if n > 1 else ''} incomplète{'s' if n > 1 else ''} "
                           f"dans les {HORIZON_JOURS} prochains jours (dès le {_date_fr(min(b['proches']))})")
        detail = ", ".join(f"{k} {_LIBELLES[t]}{'s' if k > 1 else ''}" for t, k in b["manques"].most_common())
        notifier_admins(
            db, background_tasks, TYPE,
            titre=f"Créneaux à compléter : {p.nom}",
            message="; ".join(phrases) + f". Manque : {detail}.",
            planning_id=p.id,
            envoyer_email=False,
        )
        crees += 1
    if crees:
        db.commit()
    return crees
