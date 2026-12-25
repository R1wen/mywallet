import { cn } from "@/lib/utils";

/**
 * Logo myWallet (ADR-047) : seule exception à la charte (dégradé, vert de marque).
 * Fichier source : assets/brand/logo.png ; tailles générées par scripts/icons.ts.
 */
export function LogoMark({ size = 20, className }: { size?: 20 | 24; className?: string }) {
  return (
    // Petite image statique servie telle quelle : next/image n'apporte rien ici.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/icons/logo-48.png"
      alt=""
      aria-hidden
      width={size}
      height={size}
      className={cn("shrink-0", size === 24 ? "size-6" : "size-5", className)}
    />
  );
}
