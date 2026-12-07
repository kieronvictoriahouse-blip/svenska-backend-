'use client';
import DrapeauxConversion from './DrapeauxConversion';

/* Croissance → Fonctions Conversion : registre des drapeaux (CV2) et
   interrupteurs commerciaux journalisés (double clé). */
export default function FonctionsConversion() {
  return (
    <>
      <div className="sc-head">
        <div>
          <div className="sc-title">Fonctions Conversion</div>
          <div className="sc-sub">Ce qui est allumé, coupé ou en attente, et pourquoi · deux clés pour chaque fonction</div>
        </div>
      </div>
      <DrapeauxConversion />
    </>
  );
}
