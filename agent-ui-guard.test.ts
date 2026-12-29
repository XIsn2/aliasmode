import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("AI assistant tool-icon layout regression guard", () => {
  test("agent-tools-icons uses positive gap and never uses negative margin stacking", () => {
    const css = readFileSync(join(import.meta.dir, "web", "agent.css"), "utf8");
    const iconsRuleMatch = css.match(/\.agent-tools-icons\s*\{([^}]*)\}/);
    expect(iconsRuleMatch).not.toBeNull();
    const iconsBody = iconsRuleMatch![1]!;
    expect(iconsBody).toContain("flex-shrink: 0");
    expect(/gap\s*:\s*[1-9]\d*px/.test(iconsBody)).toBe(true);

    // Ensure no rule targeting .agent-tools-icons children re-introduces negative margin overlap.
    const childRules = css.match(/\.agent-tools-icons[^{]*\{[^}]*\}/g) ?? [];
    for (const rule of childRules) {
      expect(/margin(?:-(?:left|right|inline-start|inline-end))?\s*:\s*-\d/.test(rule)).toBe(false);
    }
  });

  test("ToolSteps caps rendered icons and keeps icons container intact", () => {
    const tsx = readFileSync(join(import.meta.dir, "web", "agent.tsx"), "utf8");
    expect(tsx).toContain("className=\"agent-tools-icons\"");
    expect(tsx).toMatch(/\.slice\(0,\s*3\)/);
  });

  test("live view theme picker is pure-icon, name-only, and avoids overlapping backdrop-filter seams", () => {
    const panelTsx = readFileSync(join(import.meta.dir, "web", "components", "live-view-panel.tsx"), "utf8");
    expect(panelTsx).toContain("lv-icon-btn lv-theme-btn");
    expect(panelTsx).not.toContain("<span>风格</span>");
    expect(panelTsx).not.toContain("lv-theme-desc");

    const css = readFileSync(join(import.meta.dir, "web", "agent.css"), "utf8");
    const emptyRule = css.match(/\.lv-empty\s*\{([^}]*)\}/);
    expect(emptyRule).not.toBeNull();
    expect(emptyRule![1]!).toContain("backdrop-filter: none");
    expect(emptyRule![1]!).not.toMatch(/backdrop-filter\s*:\s*blur/);

    const popRule = css.match(/\.lv-theme-pop\s*\{([^}]*)\}/);
    expect(popRule).not.toBeNull();
    expect(popRule![1]!).not.toMatch(/backdrop-filter\s*:\s*blur/);
  });

  test("statusbar (12px/400), bulk toolbar (13px/400), global buttons (13px/400), tooltips (12px/400), media controls (400), sidebar actions (600), and portaled row-more-menu", () => {
    const styles = readFileSync(join(import.meta.dir, "web", "styles.css"), "utf8");
    const appTsx = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");

    const globalBtn = styles.match(/\.btn,\s*\.iconbtn\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(globalBtn).toContain("font-family: var(--font)");
    expect(globalBtn).toContain("font-size: var(--t-sm)");
    expect(globalBtn).toContain("font-weight: 400");

    const selcount = styles.match(/\.toolbar \.selcount\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(selcount).toContain("font-family: var(--font)");
    expect(selcount).toContain("font-size: var(--t-sm)");
    expect(selcount).toContain("font-weight: 400");

    const tbtn = styles.match(/\.toolbar \.btn\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(tbtn).toContain("font-family: var(--font)");
    expect(tbtn).toContain("font-size: var(--t-sm)");
    expect(tbtn).toContain("font-weight: 400");

    const statusbar = styles.match(/\.statusbar\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(statusbar).toContain("font-family: var(--font)");
    expect(statusbar).toContain("font-size: var(--t-xs)");
    expect(statusbar).toContain("font-weight: 400");

    const pagerSelect = styles.match(/\.statusbar \.pager \.select\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(pagerSelect).toContain("font-size: var(--t-xs)");
    expect(pagerSelect).toContain("font-weight: 400");

    const rollingStatus = styles.match(/\.statusbar \.stat \.rolling-num,\s*\.statusbar \.stat \.stat-num\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rollingStatus).toContain("font-family: var(--font)");
    expect(rollingStatus).toContain("font-size: var(--t-xs)");
    expect(rollingStatus).toContain("font-weight: 400");

    const tipAfter = styles.match(/\.tip::after\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(tipAfter).toContain("font-family: var(--font)");
    expect(tipAfter).toContain("font-size: var(--t-xs)");
    expect(tipAfter).toContain("font-weight: 400");

    const floatTip = styles.match(/\.row-action-float-tip\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(floatTip).toContain("font-family: var(--font)");
    expect(floatTip).toContain("font-size: var(--t-xs)");
    expect(floatTip).toContain("font-weight: 400");

    const settingsTitle = styles.match(/\.settings-toggle-title\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(settingsTitle).toContain("font-family: var(--font)");
    expect(settingsTitle).toContain("font-weight: 400");

    const beInput = styles.match(/\.be-input,\s*\.be-select\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(beInput).toContain("font-family: var(--font)");
    expect(beInput).toContain("font-weight: 400");

    const kbInput = styles.match(/\.settings-kb-input\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(kbInput).toContain("font-family: var(--font)");
    expect(kbInput).toContain("font-weight: 400");

    const newBtn = styles.match(/(?:^|\n)\.newrow \.newbtn\s*\{([^}]*)\}/)?.[1] ?? "";
    const importBtn = styles.match(/(?:^|\n)\.newrow \.importbtn\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(newBtn).toContain("font-weight: 600");
    expect(importBtn).toContain("font-weight: 600");

    const rowMoreCss = styles.match(/\.popover\.row-more-menu\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rowMoreCss).toContain("z-index: 9990");
    expect(appTsx).toMatch(/rowMoreMenuExit\.shouldRender && rowMoreMenuExit\.snapshot === p\.id && createPortal\(/);
  });

  test("statusbar shows only running count, AI icon uses minimal bot head (option B), and sidebar icons/text are strictly aligned", () => {
    const appTsx = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");
    const iconsTsx = readFileSync(join(import.meta.dir, "web", "components", "app-icons.tsx"), "utf8");
    const styles = readFileSync(join(import.meta.dir, "web", "styles.css"), "utf8");

    const footerMatch = appTsx.match(/<footer className="statusbar">([\s\S]*?)<\/footer>/);
    expect(footerMatch).not.toBeNull();
    const footerBody = footerMatch![1]!;
    expect(footerBody).toContain("runningCount");
    expect(footerBody).toContain('{t("running")}');
    expect(footerBody).not.toContain('{t("profiles")}');
    expect(footerBody).not.toContain("stat-selected");

    expect(iconsTsx).toMatch(/agent:\s*<>.*M12 4v2\.5.*rx="4\.5".*<\/>/);
    expect(iconsTsx).not.toContain("M12 3l1.8 5.2");
    expect(iconsTsx).toMatch(/copy:\s*<>.*y="9\.5".*<\/>/);
    expect(iconsTsx).toMatch(/trash:\s*<>.*M4 6\.5h16.*<\/>/);

    const folderIcon = styles.match(/\.folder \.icon\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(folderIcon).toContain("width: 16px");
    expect(folderIcon).toContain("height: 16px");

    const sidehead = styles.match(/(?:^|\n)\.sidehead\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(sidehead).toContain("padding: 6px 11px");
    expect(sidehead).toContain("line-height: 1.2");

    const sideheadChev = styles.match(/\.sidehead \.chev\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(sideheadChev).toContain("align-items: center");
    expect(sideheadChev).toContain("justify-content: center");

    const newgroup = styles.match(/button\.newgroup\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(newgroup).toContain("padding: 8px 11px");
    expect(newgroup).toContain("line-height: 1.2");

    const navlabel = styles.match(/(?:^|\n)\.navitem \.navlabel\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(navlabel).toContain("display: inline-flex");
    expect(navlabel).toContain("align-items: center");
    expect(navlabel).toContain("line-height: 1.2");

    const newrowLabel = styles.match(/\.sidebar:not\(\.collapsed\) \.newrow \.btn \.navlabel\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(newrowLabel).toContain("display: inline-flex");
    expect(newrowLabel).toContain("align-items: center");

    expect(appTsx).toContain("style={{ paddingLeft: 11 + depth * 16 }}");
  });

  test("row-more-menu opens to the right and bulk toolbar overlays filterbar with zero shift", () => {
    const appTsx = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");
    const styles = readFileSync(join(import.meta.dir, "web", "styles.css"), "utf8");

    expect(appTsx).toContain("const fitsRight = rect.right + gap + menuW <= window.innerWidth - 8;");
    expect(appTsx).toContain("rect.right + gap");
    expect(appTsx).toContain("Math.min(rect.top, window.innerHeight - menuH - 8)");

    expect(appTsx).toContain('className="filterbar-stage"');
    expect(appTsx).toContain('is-covered');
    expect(appTsx).toContain("toolbar toolbar-overlay active");
    expect(appTsx).toContain("toolbarClearRef");
    expect(appTsx).toContain("toolbar-clear-btn");

    const stageRule = styles.match(/\.filterbar-stage\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(stageRule).toContain("position: relative");
    expect(stageRule).toContain("border-bottom: 1px solid var(--line-soft)");

    const coveredRule = styles.match(/\.filterbar\.is-covered\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(coveredRule).toContain("opacity: 0");
    expect(coveredRule).toContain("pointer-events: none");

    const overlayRule = styles.match(/\.toolbar\.toolbar-overlay\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(overlayRule).toContain("position: absolute");
    expect(overlayRule).toContain("inset: 0");
    expect(overlayRule).toContain("border: 0");
    expect(overlayRule).toContain("border-radius: calc(var(--r-xl) - 1px) calc(var(--r-xl) - 1px) 0 0");
    expect(overlayRule).toContain("background: var(--surface)");

    const clearBtnRule = styles.match(/\.toolbar \.iconbtn\.toolbar-clear-btn\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(clearBtnRule).toContain("margin-left: auto");

    expect(appTsx).toContain("useExitTransition(selected.size > 0 ? selected : null, 140)");
    expect(appTsx).toContain('!document.querySelector(".modal-backdrop, .popover")');

    expect(styles).toContain("@keyframes toolbar-overlay-in");
    expect(styles).toContain("@keyframes toolbar-overlay-out");
    expect(styles).not.toContain("@keyframes toolbar-accent-sweep");
    expect(styles).not.toContain(".toolbar.toolbar-overlay::before");
    expect(coveredRule).toContain("translate3d(0, -6px, 0)");
    expect(overlayRule).toContain("toolbar-overlay-in 175ms");

    const overlayExitRule = styles.match(/\.toolbar\.toolbar-overlay\.is-exiting\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(overlayExitRule).toContain("toolbar-overlay-out 140ms");
  });
});
