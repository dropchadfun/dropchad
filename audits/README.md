# Security reviews

## Independent security review, December 2026

Independent security review by [Bube](https://github.com/BubeAudit) ([X](https://x.com/0xbube)),
December 2026. Final report.

- **Scope:** EVM contracts, Solana program, API integrations and related authentication flows.
- **Result:** 6 low severity findings and 2 informational. No critical, high or medium findings.

| ID | Finding | Severity | Status |
|---|---|---|---|
| L-01 | Implementation prediction / creation race | Low | Fixed |
| L-02 | Live rent calculation | Low | Fixed |
| L-03 | Freeze-authority mint exceptions | Low | Accepted |
| L-04 | Zero-address native claims | Low | Mitigated |
| L-05 | Contract binder compatibility | Low | Accepted |
| L-06 | External Pons factory failures | Low | Accepted |
| I-01 | Solana handle-claim recipient validation | Informational | Fixed |
| I-02 | DropCreated event completeness | Informational | Fixed |

### Mitigated

- **L-04:** The API and the website reject the zero address. The contract level check comes with
  the next contract release.

### Accepted

- **L-03:** On Solana, drops accept USDC, USDT and USD1, whose issuers can freeze token accounts.
  If an issuer freezes a drop's vault or a receiver, claims and the refund wait until it is
  unfrozen. If the vault is never unfrozen, the funds stay locked. This is an accepted trust
  assumption in these stablecoins.
- **L-05:** The binder on Robinhood Chain is a normal wallet with no contract code, on purpose.
  Handle claims accept only its ECDSA signature.
- **L-06:** The Pons adapters read the Pons factory when a drop is created. If that lookup fails,
  Pons drop creation fails closed and other drops are not affected. This is an availability
  issue, not a demonstrated theft or withdrawal path. Future adapters will add explicit error
  catching.

### Notes

- The statuses reflect our updates. They are not independent retest results.
- This is a best effort manual review, not a guarantee.

Full original report:
[dropchad-security-assessment-bube-2026-12.pdf](dropchad-security-assessment-bube-2026-12.pdf)
