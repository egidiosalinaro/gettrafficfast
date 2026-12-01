import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ProductPreview } from "@/components/landing/product-preview";
import { Pillars } from "@/components/landing/pillars";
import { appNav } from "@/components/dashboard/nav";

describe("landing positioned on the three ways people find you", () => {
  it("presents replies, SEO and AI answers, in the order the value arrives", () => {
    const html = renderToStaticMarkup(<Pillars engines={["gemini"]} />);
    const replies = html.indexOf("Replies");
    const seo = html.indexOf("SEO");
    const ai = html.indexOf("AI answers");
    expect(replies).toBeGreaterThanOrEqual(0);
    expect(replies).toBeLessThan(seo);
    expect(seo).toBeLessThan(ai);
  });

  it("names the engines it asks, and never Copilot or AI Overviews as asked", () => {
    const html = renderToStaticMarkup(<Pillars engines={["chatgpt", "claude", "gemini"]} />);
    expect(html).toContain("GTF asks ChatGPT, Claude and Gemini");
    expect(html).not.toContain("Copilot");
    expect(html).not.toContain("AI Overviews");
  });

  it("shows Growth as an example, not as a measured result", () => {
    const html = renderToStaticMarkup(<ProductPreview />);
    expect(html).toContain("Example · not a measurement");
    expect(html).toContain("per engine");
    expect(html).toContain("not measured");
    expect(html).not.toMatch(/\d+%/);
  });
});

describe("the app's map", () => {
  it("is four sections: Today, Growth, Content, Settings", () => {
    expect(appNav.map((item) => item.title)).toEqual([
      "Today",
      "Growth",
      "Content",
      "Settings",
    ]);
  });
});
