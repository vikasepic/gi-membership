"use client";

import Link from "next/link";
import type { ComponentProps } from "react";

/**
 * Back, meaning the page they came from. `href` is only for somebody who came
 * from nowhere: the checkout opened from an email or in a new tab.
 *
 * `canGoBack` is true when the page behind this one is ours. The referrer
 * covers browsers without the Navigation API and a page on another site that
 * linked straight here.
 */
export function BackLink(props: Omit<ComponentProps<typeof Link>, "onNavigate">) {
  return (
    <Link
      {...props}
      onNavigate={(e) => {
        const nav = (window as { navigation?: { canGoBack: boolean } }).navigation;
        if (window.history.length < 2 || !(nav?.canGoBack || document.referrer)) return;
        e.preventDefault();
        window.history.back();
      }}
    />
  );
}
