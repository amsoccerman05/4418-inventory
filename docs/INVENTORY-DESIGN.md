# IMPULSE Inventory design rules

Follow the [shared IMPULSE Design System guide](https://github.com/amsoccerman05/4418-team-hub/blob/main/docs/IMPULSE-DESIGN-SYSTEM.md) for visual work. [Fluent 2 layout](https://fluent2.microsoft.design/layout) is the primary spacing and responsive-layout reference; [Atlassian spacing](https://atlassian.design/foundations/spacing/) informs workflow grouping. These are references, not framework dependencies.

- Keep the current IMPULSE brand, DM Sans / Manrope, and semantic `--suite-*` tokens in `src/design-system.css` and `src/suite-colors.css`. Do not add new arbitrary state colors or hard-code light-mode colors in component overrides. Keep labels for success, warning, stock and error states; color alone is insufficient.
- Use existing space tokens `--space-1` through `--space-6` (4, 8, 12, 16, 24, 32px). Use `--panel-padding` and `--grid-gap` for panels; preserve established 20px desktop panel spacing and responsive 16px spacing. Use existing shared radii, surface, and border tokens.
- Keep the desktop task-oriented table, and the phone result cards with their existing photo, location, quantity, status and details sections. Do not turn operational search lists into a decorative page or make status available only on hover.
- Search, filter disclosure, quantity increments/decrements, location/details, dialog close and save/cancel must be independently operable, clearly labeled and at least 44px high/wide for action targets. Keep the visible keyboard outline; do not clip focus at a stepper edge. At phone widths, text inputs/selects use at least 16px.
- Use one primary action for an editing task. Keep optional metadata disclosed on request; keep error and unsaved-change recovery visible. Do not alter or bypass permissions, storage, saves, quantity transactions, lock protections or navigation when styling.
- The targeted Inventory overrides live in `src/inventory-workflow.css` after the shared system. Keep them scoped to Inventory workflows, and prefer shared tokens over duplicating the suite palette.
- This is not a new theme switcher or a full accessibility certification. Where the app supplies a theme palette, controls should inherit it. Verify contrast again if modifying shared semantic light/dark palette values.

## Regression check for each UI patch

1. In isolated demo mode, search for an item, expand filters, change a filter and collapse them without losing selection. On a 320px and 390px viewport, check actions and field labels are visible without page-wide sideways scrolling. At desktop widths, retain table layout and allowable table-local scrolling.
2. Use Tab to reach search clear, then check focus indication. Visit details, save/cancel and verify that the unsaved-change confirmation still works.
3. Check primary controls are at least 44px and inputs/selects at phone widths are legible and fit.
4. Run `npm run build`, `npm run test:security`, `npm run test:unit` and `npm run test:e2e`; the latter runs synthetic localStorage fixtures, including `tests/inventory-design.spec.ts`. Never test writes against production. The shared mock-suite and logistics Playwright checks should also stay green.
