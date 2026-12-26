# Phase 1 API role matrix

| Endpoint | SUPER_ADMIN / ADMIN | ACCOUNTANT | SALES / OFFICE_ADMIN |
|----------|---------------------|------------|----------------------|
| GET /parties, /items | yes | yes | yes |
| POST /parties/draft | yes | yes | yes |
| PATCH /parties/:id | yes | yes | yes |
| POST approve/reject/block/add-roles | yes | no* | no |
| POST /opening-stock/dry-run | yes | yes | no |
| POST /items, /batches, /price-lists | admin | no | no |

*Accountant may approve parties only if given ADMIN role in JWT; use ADMIN job for onboarding approval.

Web counter: same visibility; disabled buttons show missing role in UI.