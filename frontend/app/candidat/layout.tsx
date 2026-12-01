import { CandidatHeader } from "./_ui";
import { EspaceFooter } from "../_espace/ui";
import "./defilement.css";

export default function CandidatLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="espace-candidat min-h-screen bg-[#F5F5F5] flex flex-col">
      <CandidatHeader />
      <div className="flex-1">{children}</div>
      <EspaceFooter />
    </div>
  );
}
