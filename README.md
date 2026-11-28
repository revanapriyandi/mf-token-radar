# Meridian

[![token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/revanapriyandi/mf-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/revanapriyandi/mf-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

Token launch radar for the [token-radar-01](https://make.fun/bounty/token-radar-01) bounty. `main.ts` reads a sealed DefiLlama snapshot and writes a ranked board of protocols that record no token, plus a static dashboard.

Implied value is `TVL × category anchor × growth × tenure`. The anchor is the snapshot's own market-cap-to-TVL median for protocols that already trade, shrunk toward the global median. Growth damps the seven-day TVL change. Tenure rises with days listed while the protocol still records no token. Protocols that already record a token, wrapped or bridged products, and names above the floor that the watchlist leaves out are not ranked.

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

MIT licensed.
