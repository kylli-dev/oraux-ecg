import { NextRequest, NextResponse } from "next/server";
import { setAdminSessionCookie } from "../_session";
import { BackendWakingUpError, backendConfigured, postAdminAuth } from "../_backend";

export async function POST(req: NextRequest) {
  try {
    const { username, password, captcha } = await req.json();

    if (!process.env.JWT_SECRET || !backendConfigured()) {
      return NextResponse.json({ error: "Configuration serveur manquante" }, { status: 500 });
    }
    if (!username || !password) {
      return NextResponse.json({ error: "Identifiants incorrects" }, { status: 401 });
    }

    let backendRes: Response;
    try {
      backendRes = await postAdminAuth("login", { username, password, captcha: typeof captcha === "string" ? captcha : null });
    } catch (e) {
      if (e instanceof BackendWakingUpError) {
        return NextResponse.json(
          { error: "Le serveur redémarre, veuillez réessayer dans quelques instants.", code: "backend_waking_up" },
          { status: 503 }
        );
      }
      throw e;
    }
    if (backendRes.status === 429) {
      // Trop d'échecs pour cet identifiant : message du serveur (« Réessayez dans … »)
      const d = await backendRes.json().catch(() => null);
      return NextResponse.json({ error: d?.detail ?? "Trop de tentatives. Réessayez plus tard." }, { status: 429 });
    }
    if (backendRes.status === 400) {
      // Captcha absent ou refusé
      const d = await backendRes.json().catch(() => null);
      return NextResponse.json({ error: d?.detail ?? "Vérification anti-robot échouée. Réessayez." }, { status: 400 });
    }
    if (!backendRes.ok) {
      // Message du serveur seulement pour un refus d'identifiants (il annonce les essais
      // restants) ; tout autre refus (clé admin, configuration) reste générique
      const d = await backendRes.json().catch(() => null);
      const detail = typeof d?.detail === "string" && d.detail.startsWith("Identifiants") ? d.detail : null;
      return NextResponse.json({ error: detail ?? "Identifiants incorrects" }, { status: 401 });
    }
    const admin = await backendRes.json();

    const res = NextResponse.json({ ok: true, must_change_password: !!admin.must_change_password });
    await setAdminSessionCookie(res, admin);
    return res;
  } catch (e) {
    console.error("Login error:", e);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
