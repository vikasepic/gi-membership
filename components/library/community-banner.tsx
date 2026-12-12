/**
 * The program a member holds that lives in Circle (12 Dec 2026).
 *
 * First on the library page and the largest thing on it, because for a
 * program like Founders 2027 the library is only the door. One button, a
 * plain link that opens Circle in a new tab already signed in: never
 * next/link, whose prefetch would ask Circle for a sign-in ticket nobody
 * pressed for. With no picture set the panel is one column, not an empty box.
 */
export function CommunityBanner({ card }: { card: { title: string; href: string; imageUrl: string | null } }) {
  return (
    <section
      className={`grid overflow-hidden rounded-3xl bg-navy text-white ${card.imageUrl ? "lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]" : ""}`}
    >
      <div className="order-2 flex flex-col justify-center gap-3 px-6 py-7 sm:px-8 sm:py-8 lg:order-1 lg:px-10 lg:py-10">
        <span className="inline-flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-[#f2b79c]">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7L12 3z" />
          </svg>
          Your program
        </span>
        <h2 className="text-balance text-[28px]! font-extrabold! leading-[1.08]! tracking-tight text-white! sm:text-[34px]!">{card.title}</h2>
        <p className="max-w-[46ch] text-pretty text-[15px] leading-relaxed text-[#d6deea]">
          Everything for this program is in the community: the live classes, the calls and your group.
        </p>
        <div className="pt-2">
          <a
            href={card.href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-primary px-7 py-4 font-display text-[15px] font-semibold text-primary-fg transition-[background-color,transform,box-shadow] hover:-translate-y-px hover:bg-primary-hover hover:shadow-[0_10px_20px_-10px_rgba(200,101,61,.8)] sm:w-auto"
          >
            Open the community
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M14 4h6v6" />
              <path d="M20 4l-9 9" />
              <path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
            </svg>
          </a>
        </div>
        <p className="text-[12.5px] leading-snug text-[#a9b6c8]">
          Opens in a new tab, already signed in. On your phone, the Circle app uses the password from Circle&rsquo;s own email.
        </p>
      </div>
      {card.imageUrl && (
        <div data-banner-picture className="order-1 flex items-center justify-center bg-[#1b406f] p-5 sm:p-6 lg:order-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={card.imageUrl} alt="" className="aspect-[16/10] w-full max-w-[34rem] rounded-2xl object-contain" />
        </div>
      )}
    </section>
  );
}
