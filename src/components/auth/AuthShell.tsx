import Link from "next/link";
import { BrandMark } from "@/components/brand/BrandMark";
import { Container } from "@/components/ui/Container";
import { siteConfig } from "@/lib/config/site";

type Step = { label: string };

/**
 * The frame every sign-in / sign-up screen shares: on phones a single card,
 * on larger screens a brand panel beside it. `steps` + `current` draw the
 * progress for multi-step flows (sign-up, password reset).
 */
export function AuthShell({
  title,
  subtitle,
  steps,
  current,
  children,
  footer,
}: {
  title: string;
  subtitle?: React.ReactNode;
  steps?: Step[];
  current?: number;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <Container className="py-8 sm:py-14">
      <div className="mx-auto grid max-w-5xl overflow-hidden border border-earth-brown/15 bg-ivory shadow-[0_1px_0_rgba(74,48,39,0.04),0_24px_48px_-28px_rgba(74,48,39,0.35)] md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <aside className="relative hidden overflow-hidden bg-terracotta-deep p-10 text-ivory md:flex md:flex-col md:justify-between">
          <BrandMark className="pointer-events-none absolute -right-32 -bottom-32 h-72 w-72 text-ivory/[0.07]" />
          <Link href="/" className="relative inline-flex items-center gap-3 text-ivory">
            <BrandMark className="h-9 w-9 text-gold" />
            <span className="font-display text-2xl">{siteConfig.name}</span>
          </Link>
          <div className="relative">
            <p className="font-display text-3xl leading-snug">Handmade art, with an account that keeps it safe.</p>
            <ul className="mt-8 space-y-3 text-sm text-ivory/85">
              <li className="flex gap-3"><Tick />Your mobile number is verified by a one-time SMS code.</li>
              <li className="flex gap-3"><Tick />Passwords are stored only as Argon2id hashes.</li>
              <li className="flex gap-3"><Tick />Track orders, returns and your wishlist in one place.</li>
            </ul>
          </div>
          <p className="relative text-xs tracking-widest text-ivory/60 uppercase">{siteConfig.tagline}</p>
        </aside>

        <section className="px-5 py-8 sm:px-10 sm:py-12">
          <Link href="/" className="mb-6 inline-flex items-center gap-2 text-terracotta md:hidden" aria-label={`${siteConfig.name} home`}>
            <BrandMark className="h-7 w-7" />
            <span className="font-display text-xl text-charcoal">{siteConfig.name}</span>
          </Link>
          {steps && current !== undefined && <Steps steps={steps} current={current} />}
          <h1 className="font-display text-3xl text-charcoal sm:text-4xl">{title}</h1>
          {subtitle && <div className="mt-2 text-sm leading-relaxed text-earth-brown/80">{subtitle}</div>}
          <div className="mt-8">{children}</div>
          {footer && <div className="mt-8 border-t border-earth-brown/10 pt-6 text-sm text-earth-brown/80">{footer}</div>}
        </section>
      </div>
    </Container>
  );
}

function Tick() {
  return (
    <svg viewBox="0 0 20 20" className="mt-0.5 h-4 w-4 shrink-0 text-gold" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M4 10.5l4 4 8-9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Steps({ steps, current }: { steps: Step[]; current: number }) {
  return (
    <ol className="mb-6 flex items-center gap-2 text-xs" aria-label="Progress">
      {steps.map((step, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={step.label} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
            <span
              className={`flex h-6 w-6 items-center justify-center rounded-full border text-[11px] ${
                done ? "border-olive bg-olive text-ivory" : active ? "border-terracotta bg-terracotta text-ivory" : "border-earth-brown/25 text-earth-brown/60"
              }`}
            >
              {done ? "✓" : i + 1}
            </span>
            <span className={active ? "text-charcoal" : "text-earth-brown/60"}>
              {step.label}
              {done && <span className="sr-only"> (done)</span>}
            </span>
            {i < steps.length - 1 && <span className="mx-1 h-px w-5 bg-earth-brown/20 sm:w-8" aria-hidden="true" />}
          </li>
        );
      })}
    </ol>
  );
}

export const SIGN_UP_STEPS = [{ label: "Mobile" }, { label: "Verify" }, { label: "Details" }];
export const RESET_STEPS = [{ label: "Mobile" }, { label: "Verify" }, { label: "New password" }];
