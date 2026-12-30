# Inventory health

The Dashboard has one **Open inventory health** link for active mentors and
accounts that satisfy the existing server-side named lead capability (ready
account Lead, Admin Lead or eligible assigned functional lead). Direct
`#health` access uses the same role and capability gate. This page is read-only
and reuses existing stock, item editor, verification and duplicate definitions;
selecting a row uses the existing editor/drawer and unchanged write permissions.
When data is stale, the page says so. No inventory or configuration writes,
role changes, report resolution or new personal-data collection are made by
the dashboard.

- Missing tool records count expected quantity not accounted for anywhere
  (stock intentionally moved elsewhere is not missing).
- Low/out-of-stock records compare total tracked quantity to minimum.
- Unverified drawers have one or more direct configured item/balance counts not
  verified in the last 90 days. Empty drawers have no counts to verify; inactive,
  travel and checkout locations are omitted. For a team-area filter, only
  matching item counts contribute to the drawer flag.
- Duplicate flags use the existing same normalized name, location, ownership and
  item-type match; count means number of flagged item records, not groups.
  A possible duplicate is not permission to delete or merge records.
- Location report metrics show counts only, by item area when available or
  location area otherwise. Reports with no known area are unassigned.
  They count all unresolved reports, including ones beyond the mentor queue's
  newest-50 limit. Mentors still review the full reports through Locations.
  No report ID, reporter ID, item/location identifier, specific report type,
  timestamp or report content is exposed to leads. Zero means the aggregate
  request succeeded and there are no reports; demo mode, RPC failure or denied
  access is clearly distinguished.

## Backend rollout

The named role boundary already exists in the production rename capability.
Apply the additive `20261230023001_inventory_health_summary.sql` after that
migration and the existing location reports migration. It adds a fixed-purpose,
authenticated-only private SECURITY DEFINER function with a fully qualified,
fixed search path and explicit authenticated eligible-lead check, plus a public
SECURITY INVOKER wrapper. The narrowly scoped function bypasses the underlying
mentor-only RLS **only to return counts grouped by existing team area**. It does
not change the underlying RLS or grants, cannot accept caller-supplied IDs or
roles, and does not add write access. Review the privacy implications of
sharing aggregate (not individual) issue counts with existing eligible leads.
No production records should be used for rollout tests.
