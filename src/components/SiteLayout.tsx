import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useStore } from "@/lib/store";
import { Button } from "./ui-kit";
import { ArrowRight, CalendarDays, MapPin, Menu, MessageCircle, Send, Sparkles, Ticket, X } from "lucide-react";
import { CursorBlob } from "./GenZFx";
import clientLogoUrl from "@/assets/rsvp-client-logo.png";
import { getMemberSession, listPublishedEvents, signOutMember, submitNewsletterSubscription } from "@/lib/database";
import { eventSlug, formatDate, type EventItem } from "@/lib/data";
import { EventImage } from "./EventImage";
const clientLogo = { url: clientLogoUrl };
const whatsappNumber = String(import.meta.env["VITE_RSVP_WHATSAPP_NUMBER"] || "").replace(/\D/g, "");
const whatsappChatUrl = whatsappNumber
  ? `https://wa.me/${whatsappNumber}?text=${encodeURIComponent("Hi RSVP DXB, I'd love to know more.")}`
  : null;
const memberWhatsappChatUrl = whatsappNumber
  ? `https://wa.me/${whatsappNumber}?text=${encodeURIComponent("Hi RSVP DXB")}`
  : "https://wa.me/?text=Hi%20RSVP%20DXB";

export { memberWhatsappChatUrl };

const NAV = [
  { to: "/events", label: "Events" },
  { to: "/membership", label: "Membership" },
  { to: "/host", label: "Host" },
  { to: "/wall", label: "Events Wall" },
  { to: "/press", label: "Press" },
  { to: "/about", label: "About" },
  { to: "/tickets", label: "Tickets & Offers" },
] as const;

export function SiteHeader({ overlay = false }: { overlay?: boolean }) {
  const { profile, signOut, hydrateMember } = useStore();
  const navigate = useNavigate();
  const readMemberSession = useServerFn(getMemberSession);
  const endMemberSession = useServerFn(signOutMember);
  const [scrolled, setScrolled] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const closeMobileMenu = () => setMobileMenuOpen(false);

  useEffect(() => {
    let current = true;
    void readMemberSession().then((member) => {
      if (current) hydrateMember(member);
    }).catch(() => {
      if (current) hydrateMember(null);
    });
    return () => { current = false; };
  }, [readMemberSession, hydrateMember]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 60);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileMenuOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [mobileMenuOpen]);

  return (
    <header className={`customer-header sticky top-0 z-50 border-b border-border/70 bg-background/95 backdrop-blur${overlay ? " customer-header-overlay" : ""}${scrolled ? " is-scrolled" : ""}`}>
      <div className="header-main mx-auto min-h-20 w-full max-w-[1600px] items-center gap-4 px-5 lg:px-10">
        <Link to="/" className="customer-logo shrink-0" aria-label="RSVP DXB home">
          <img src={clientLogo.url} alt="RSVP DXB" width={132} height={60} />
        </Link>

        <nav id="customer-main-navigation" className={`customer-nav flex items-center gap-5${mobileMenuOpen ? " is-open" : ""}`} aria-label="Main navigation">
          {NAV.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              onClick={() => setMobileMenuOpen(false)}
              className="header-nav-link text-xs font-medium uppercase text-foreground transition-colors hover:text-primary"
              activeProps={{ className: "text-primary" }}
            >
              {item.label}
            </Link>
          ))}
          <Link to="/tickets" className="mobile-only-link mobile-last-minute-link" onClick={closeMobileMenu}>Last minute ticket</Link>
          {!profile.signedIn ? <Link to="/signin" className="mobile-only-link" onClick={() => setMobileMenuOpen(false)}>Sign in</Link> : null}
        </nav>

        <div className="header-actions flex items-center gap-2">
          <Link to="/tickets" className="header-ticket"><span className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground"><Ticket size={15} />Last minute ticket</span></Link>
          {profile.signedIn ? (
            <>
              <Link to="/me" className="inline-flex h-9 items-center justify-center rounded-md border border-input bg-background px-3 text-xs font-medium text-foreground">My account</Link>
              <Button size="sm" variant="ghost" onClick={async () => {
                try {
                  await endMemberSession();
                } catch {
                  // Clear the local member state and leave the protected page even if
                  // the session cleanup request fails; the server still guards /me.
                }
                signOut();
                hydrateMember(null);
                await navigate({ to: "/" });
              }}>
                Sign out
              </Button>
            </>
          ) : (
            <>
              <Link to="/signin" className="hidden h-9 items-center justify-center rounded-md px-3 text-xs font-medium text-foreground hover:bg-accent sm:inline-flex">Sign in</Link>
              <Link to="/register" className="inline-flex h-9 items-center justify-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground">Register</Link>
            </>
          )}
        </div>
        <button
          type="button"
          className="mobile-menu-toggle"
          aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
          aria-controls="customer-main-navigation"
          aria-expanded={mobileMenuOpen}
          onClick={() => setMobileMenuOpen((open) => !open)}
        >
          {mobileMenuOpen ? <X size={23} /> : <Menu size={23} />}
        </button>
      </div>
      {mobileMenuOpen ? <button type="button" className="mobile-menu-backdrop" aria-label="Close navigation menu" onClick={closeMobileMenu} /> : null}

    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="customer-footer border-t border-border bg-surface">
      <div className="footer-newsletter">
        <p className="eyebrow">The city is better together.</p>
        <p className="footer-newsletter-sub"><Link to="/apps" className="underline underline-offset-4">Add RSVP DXB to your home screen</Link></p>
        <h2>GET ON THE LIST.</h2>
        <p className="footer-newsletter-sub">New rooms, secret dinners and last-minute drops — straight to your inbox.</p>
        <NewsletterForm />
      </div>
      <div className="mx-auto grid w-full max-w-6xl gap-10 px-5 py-14 md:grid-cols-4">
        <div>
          <Link to="/" className="footer-logo" aria-label="RSVP DXB home"><img src={clientLogo.url} alt="RSVP DXB" width={180} height={82} loading="lazy" /></Link>
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            Dubai's invitation-only guest list for media, creators, tastemakers and the private
            circle. A Tickbox UAE company.
          </p>
        </div>
        <FooterCol
          title="Platform"
          links={[
            ["/events", "What is on"],
            ["/top-picks", "Top Picks"],
            ["/wall", "Events Wall"],
            ["/membership", "Membership"],
            ["/me", "Member area"],
            ["/privacy", "Privacy policy"],
            ["/terms", "Terms of use"],
          ]}
        />
        <FooterCol
          title="Business"
          links={[
            ["/host", "Host an event"],
            ["/host", "House parties"],
            ["/press", "Press"],
            ["/about", "Partner with us"],
          ]}
        />
        <FooterCol
          title="Find us / Stay connected"
          links={[
            ["/contact", "Find Us"],
            ["/signin", "Members login"],
            ["/contact", "Talk to us"],
            ["/faq", "FAQ"],
          ]}
        />
      </div>
      <div className="border-t border-border px-5 py-5 text-center text-[11px] text-muted-foreground">
        <span>Powered by </span><span className="footer-credit">Perception Labz</span>
      </div>
    </footer>
  );
}

function NewsletterForm() {
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const [done, setDone] = useState(false);
  const [deliveryWarning, setDeliveryWarning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const subscribe = useServerFn(submitNewsletterSubscription);
  return done ? (
    <div className="footer-newsletter-done" role="status">
      <p>Thanks for subscribing. Your email has been added to the RSVP DXB list.</p>
      {deliveryWarning ? <p className="footer-newsletter-error">Your subscription was saved, but an email could not be sent. Please contact RSVP DXB if you need confirmation.</p> : null}
    </div>
  ) : (
    <form
      className="footer-newsletter-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          const result = await subscribe({ data: { email, consent } });
          setDone(true);
          setDeliveryWarning(!result.confirmationEmailSent || !result.adminEmailSent);
        } catch (submitError) {
          setError(submitError instanceof Error ? submitError.message : "We couldn’t complete your subscription. Please try again.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="footer-newsletter-field">
        <input
          type="email"
          required
          maxLength={254}
          value={email}
          autoComplete="email"
          onChange={(e) => setEmail(e.target.value)}
          placeholder="your@email.com"
          aria-label="Email address"
        />
        <button type="submit" aria-label="Subscribe" disabled={busy || !consent}><Send size={16} aria-hidden="true" />{busy ? "Sending…" : "Subscribe"}</button>
      </div>
      <label className="footer-newsletter-consent">
        <input type="checkbox" required checked={consent} onChange={(event) => setConsent(event.target.checked)} />
        <span>Email me RSVP DXB event and offer updates. I can unsubscribe at any time.</span>
      </label>
      <p className="footer-newsletter-consent">Read our <Link to="/privacy" className="underline underline-offset-4">Privacy Policy</Link>.</p>
      {error ? <p className="footer-newsletter-error" role="alert">{error}</p> : null}
    </form>
  );
}

export function WhatsAppFloat() {
  if (!whatsappChatUrl) return null;
  return (
    <a
      className="whatsapp-float"
      href={whatsappChatUrl}
      target="_blank"
      rel="noreferrer"
      aria-label="Chat with us on WhatsApp"
    >
      <MessageCircle size={26} aria-hidden="true" />
      <span className="whatsapp-float-pulse" aria-hidden="true" />
    </a>
  );
}

function FooterCol({ title, links }: { title: string; links: [string, string][] }) {
  return (
    <div>
      <p className="eyebrow">{title}</p>
      <ul className="mt-4 space-y-2">
        {links.map(([to, label], i) => (
          <li key={`${to}-${i}`}>
            <Link to={to} className="text-sm text-muted-foreground hover:text-primary">
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SitePage({ children, overlayHeader = false, showWhatsApp = false }: { children: ReactNode; overlayHeader?: boolean; showWhatsApp?: boolean }) {
  const router = useRouter();
  const { profile } = useStore();
  const [featuredEvent, setFeaturedEvent] = useState<EventItem | null>(null);
  const [popupOpen, setPopupOpen] = useState(false);
  const [popupDismissed, setPopupDismissed] = useState(false);

  useEffect(() => {
    try {
      if (sessionStorage.getItem("rsvp-upcoming-event-popup-dismissed") === "1") {
        setPopupDismissed(true);
        return;
      }
    } catch {
      // Continue without session storage when the browser blocks it.
    }
    let active = true;
    void listPublishedEvents().then((events) => {
      if (!active) return;
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai" }).format(new Date());
      const next = events
        .filter((event) => event.status === "published" && (event.endDate || event.date) >= today)
        .sort((a, b) => a.date.localeCompare(b.date))[0];
      if (!next) return;
      setFeaturedEvent(next);
      setPopupOpen(true);
    }).catch(() => {
      // The promotional popup must not interrupt normal site browsing on fetch errors.
    });
    return () => { active = false; };
  }, [router.state.location.pathname, popupDismissed]);

  useEffect(() => {
    if (!popupOpen) return;
    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissPopup();
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [popupOpen]);

  const dismissPopup = () => {
    setPopupOpen(false);
    setPopupDismissed(true);
    try { sessionStorage.setItem("rsvp-upcoming-event-popup-dismissed", "1"); } catch { /* session storage unavailable */ }
  };

  const eventPath = featuredEvent ? `/events/${encodeURIComponent(eventSlug(featuredEvent))}` : "/events";
  return (
    <div className={`customer-scope flex min-h-screen flex-col bg-background text-foreground${overlayHeader ? " customer-banner-page" : ""}`}>
      <a className="customer-skip-link" href="#main-content">Skip to content</a>
      <SiteHeader overlay={overlayHeader} />
      <CursorBlob />
      <main id="main-content" tabIndex={-1} className="flex-1">{children}</main>
      <SiteFooter />
      {showWhatsApp ? <WhatsAppFloat /> : null}
      {popupOpen && featuredEvent ? (
        <div className="upcoming-event-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) dismissPopup(); }}>
          <section className="upcoming-event-modal" role="dialog" aria-modal="true" aria-labelledby="upcoming-event-title">
            <button type="button" className="upcoming-event-close" onClick={dismissPopup} aria-label="Close upcoming event popup"><X size={20} /></button>
            <div className="upcoming-event-art"><EventImage event={featuredEvent} className="upcoming-event-image" /><span className="upcoming-event-image-shade" /><span className="upcoming-event-kicker"><Sparkles size={14} /> Coming up in Dubai</span></div>
            <div className="upcoming-event-copy">
              <p className="eyebrow">A little something on the calendar</p>
              <h2 id="upcoming-event-title">{featuredEvent.title}</h2>
              <div className="upcoming-event-meta"><span><CalendarDays size={16} />{formatDate(featuredEvent.date)}</span>{featuredEvent.venue || featuredEvent.area ? <span><MapPin size={16} />{[featuredEvent.venue, featuredEvent.area].filter(Boolean).join(" · ")}</span> : null}</div>
              <p className="upcoming-event-description">{featuredEvent.about || "Discover the details and RSVP for this upcoming RSVP DXB event."}</p>
              <div className="upcoming-event-actions">
                <Link to="/register" search={{ redirect: eventPath }} className="upcoming-event-register" onClick={dismissPopup}>Register <ArrowRight size={16} /></Link>
                <Link to="/signin" search={{ redirect: eventPath }} className="upcoming-event-signin" onClick={dismissPopup}>Sign in</Link>
              </div>
              <button type="button" className="upcoming-event-dismiss" onClick={dismissPopup}>Maybe another time</button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

export function PageHero({
  eyebrow,
  title,
  intro,
  className = "",
}: {
  eyebrow: string;
  title: string;
  intro: string;
  className?: string;
}) {
  return (
    <div className={`customer-page-hero border-b border-border bg-surface ${className}`}>
      <div className="mx-auto w-full max-w-6xl px-5 py-16">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="mt-3 max-w-3xl text-4xl md:text-5xl">{title}</h1>
        <p className="mt-4 max-w-2xl text-sm leading-relaxed text-muted-foreground">{intro}</p>
      </div>
    </div>
  );
}
