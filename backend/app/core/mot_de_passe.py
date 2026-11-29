"""
Règles de robustesse des mots de passe — appliquées partout où un mot de passe est choisi
(changement, réinitialisation, comptes admin) et respectées par les mots de passe générés.

Règles : au moins 8 caractères, 1 majuscule, 1 minuscule, 1 caractère spécial.
Les mots de passe déjà enregistrés restent valables à la connexion : la règle ne s'applique
qu'au moment d'en choisir un nouveau.
"""
from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

LONGUEUR_MIN = 8

# ── Validité des mots de passe provisoires ────────────────────────────────────
# Un mot de passe provisoire (créé/renvoyé par l'admin, envoyé par email) n'est valable que
# DUREE_PROVISOIRE. La date de fin est posée automatiquement dès que mot_de_passe_provisoire
# passe à True (écouteur SQLAlchemy plus bas), et effacée quand il repasse à False
# (changement ou réinitialisation du mot de passe). Date vide = compte antérieur : pas de limite.
DUREE_PROVISOIRE = timedelta(hours=24)

MESSAGE_PROVISOIRE_EXPIRE = (
    "Votre mot de passe provisoire a expiré (il était valable 24 heures). "
    "Cliquez sur « Mot de passe oublié ? » pour en choisir un nouveau, "
    "ou demandez à l'organisation de vous renvoyer vos identifiants."
)


def provisoire_expire(compte) -> bool:
    """True si le compte se connecte avec un mot de passe provisoire dont la validité est dépassée."""
    fin = getattr(compte, "mot_de_passe_provisoire_expire_le", None)
    if not getattr(compte, "mot_de_passe_provisoire", False) or fin is None:
        return False
    if fin.tzinfo is None:  # SQLite rend des dates sans fuseau
        fin = fin.replace(tzinfo=timezone.utc)
    return fin < datetime.now(timezone.utc)


def refuser_si_provisoire_expire(compte) -> None:
    """À appeler après vérification du mot de passe : 401 si le mot de passe provisoire a expiré."""
    if provisoire_expire(compte):
        raise HTTPException(status_code=401, detail=MESSAGE_PROVISOIRE_EXPIRE)


def _suivre_provisoire(target, value, oldvalue, initiator):
    target.mot_de_passe_provisoire_expire_le = (
        datetime.now(timezone.utc) + DUREE_PROVISOIRE if value else None
    )
    return value


def installer_suivi_provisoire() -> None:
    """Branche l'écouteur sur les comptes candidat, examinateur et surveillant (appelé une fois)."""
    from sqlalchemy import event
    from app.models.candidat import Candidat
    from app.models.examinateur import Examinateur
    from app.models.surveillant import Surveillant

    for modele in (Candidat, Examinateur, Surveillant):
        if not event.contains(modele.mot_de_passe_provisoire, "set", _suivre_provisoire):
            event.listen(modele.mot_de_passe_provisoire, "set", _suivre_provisoire, retval=True)


def _est_special(c: str) -> bool:
    return not c.isalnum() and not c.isspace()


def problemes(mot_de_passe: str) -> list[str]:
    """Liste des règles non respectées (vide si le mot de passe est valide)."""
    p = mot_de_passe or ""
    manque = []
    if len(p) < LONGUEUR_MIN:
        manque.append(f"au moins {LONGUEUR_MIN} caractères")
    if not any(c.isupper() for c in p):
        manque.append("une majuscule")
    if not any(c.islower() for c in p):
        manque.append("une minuscule")
    if not any(_est_special(c) for c in p):
        manque.append("un caractère spécial")
    return manque


def verifier(mot_de_passe: str) -> None:
    """Lève une erreur 422 au message lisible si le mot de passe ne respecte pas les règles."""
    manque = problemes(mot_de_passe)
    if manque:
        raise HTTPException(
            status_code=422,
            detail="Le mot de passe doit contenir " + ", ".join(manque) + ".",
        )


# Sans caractères ambigus (0/O, 1/l/I) : ces mots de passe sont lus dans un email puis recopiés
_MAJ = "ABCDEFGHJKLMNPQRSTUVWXYZ"
_MIN = "abcdefghijkmnopqrstuvwxyz"
_CHIF = "23456789"
_SPEC = "!@#$%&*?-+=_"


def generer(longueur: int = 12) -> str:
    """Mot de passe provisoire aléatoire qui respecte les règles (majuscule, minuscule, chiffre, spécial)."""
    rng = secrets.SystemRandom()
    obligatoires = [rng.choice(_MAJ), rng.choice(_MIN), rng.choice(_CHIF), rng.choice(_SPEC)]
    tous = _MAJ + _MIN + _CHIF + _SPEC
    reste = [rng.choice(tous) for _ in range(max(longueur, LONGUEUR_MIN) - len(obligatoires))]
    caracteres = obligatoires + reste
    rng.shuffle(caracteres)
    return "".join(caracteres)
