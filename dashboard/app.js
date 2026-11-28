// Meridian board. Reads window.RADAR (data.js, written by main.ts) and renders
// the ranked pre-token board, a trading set that is not ranked, and a detail
// view. horizonValue is the same formula lib/model.ts uses.
(function () {
  "use strict";

  var DATA = window.RADAR;
  var root = document.getElementById("app");
  if (!root) return;
  if (!DATA || !DATA.rows) {
    root.textContent = "Meridian has no board data. Run main.ts so data.js sits beside this page.";
    return;
  }

  var state = {
    view: "ranked",
    q: "",
    category: "all",
    chain: "all",
    scope: "all",
    sort: "implied",
    dir: "desc",
    selected: null
  };

  function round6(n) {
    return Math.round(n * 1e6) / 1e6;
  }

  // TVL × shrunk category anchor × damped 7-day growth × tenure with no token.
  function horizonValue(row) {
    var c = DATA.constants;
    var raw = row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d;
    var clamped = Math.max(c.growth_floor, Math.min(c.growth_cap, raw));
    var growth = round6(1 + c.growth_weight * Math.tanh(clamped / c.growth_scale));
    var age = row.age_days === null || row.age_days === undefined ? c.unknown_age_days : Math.max(0, row.age_days);
    var tenure = round6(c.tenure_floor + c.tenure_span * (Math.min(age, c.tenure_days) / c.tenure_days));
    var key = row.category || "";
    var peers = DATA.categories[key];
    var n = peers ? peers.n : 0;
    var med = peers ? peers.median : DATA.global_median;
    var anchor = round6((n * med + c.prior_n * DATA.global_median) / (n + c.prior_n));
    var implied = Math.round(row.tvl_usd * anchor * growth * tenure);
    if (!isFinite(implied) || implied < 1) implied = 1;
    if (implied > 100000000000000) implied = 100000000000000;
    return { anchor: anchor, growth: growth, tenure: tenure, implied: implied, peer_n: n, peer_median: med };
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        if (key === "class") node.className = attrs[key];
        else if (key === "text") node.textContent = attrs[key];
        else if (key.slice(0, 2) === "on") node.addEventListener(key.slice(2), attrs[key]);
        else if (attrs[key] !== null && attrs[key] !== undefined) node.setAttribute(key, String(attrs[key]));
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === "string") node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function money(n) {
    if (n === null || n === undefined || !isFinite(n)) return "—";
    var sign = n < 0 ? "-" : "";
    var v = Math.abs(n);
    if (v >= 1e9) return sign + "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return sign + "$" + (v / 1e6).toFixed(2) + "M";
    if (v >= 1e3) return sign + "$" + (v / 1e3).toFixed(1) + "K";
    return sign + "$" + Math.round(v).toLocaleString("en-US");
  }

  function full(n) {
    if (n === null || n === undefined || !isFinite(n)) return "—";
    return (n < 0 ? "-$" : "$") + Math.abs(Math.round(n)).toLocaleString("en-US");
  }

  function pct(n) {
    if (n === null || n === undefined || !isFinite(n)) return "n/a";
    return (n > 0 ? "+" : "") + n.toFixed(2) + "%";
  }

  function ageText(days) {
    if (days === null || days === undefined) return "unknown";
    if (days >= 365) return (days / 365).toFixed(1) + "y";
    return days + "d";
  }

  function dateLabel(iso) {
    var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    var parts = String(iso).split("-");
    if (parts.length !== 3) return String(iso);
    return Number(parts[2]) + " " + months[Number(parts[1]) - 1] + " " + parts[0];
  }

  function splitStep(text) {
    var costAt = text.lastIndexOf(" Cost: ");
    var timeAt = text.lastIndexOf(" Time: ");
    if (costAt < 0 || timeAt < 0) return { body: text, cost: "", time: "" };
    return {
      body: text.slice(0, costAt),
      cost: text.slice(costAt + 7, timeAt).replace(/\.\s*$/, ""),
      time: text.slice(timeAt + 7).replace(/\.\s*$/, "")
    };
  }

  function readHash() {
    var params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    var view = params.get("view");
    if (view === "trading" || view === "ranked") state.view = view;
    if (state.view === "trading" && !params.get("sort")) {
      state.sort = "mcap";
      state.dir = "desc";
    }
    state.q = params.get("q") || "";
    state.category = params.get("cat") || "all";
    state.chain = params.get("chain") || "all";
    var scope = params.get("scope");
    if (scope === "watch" || scope === "early" || scope === "up" || scope === "down" || scope === "all") state.scope = scope;
    var sort = params.get("sort");
    if (sort) state.sort = sort;
    var dir = params.get("dir");
    if (dir === "asc" || dir === "desc") state.dir = dir;
    state.selected = params.get("p") || null;
  }

  function writeHash() {
    var params = new URLSearchParams();
    if (state.view !== "ranked") params.set("view", state.view);
    if (state.q) params.set("q", state.q);
    if (state.category !== "all") params.set("cat", state.category);
    if (state.chain !== "all") params.set("chain", state.chain);
    if (state.scope !== "all") params.set("scope", state.scope);
    if (state.sort !== "implied" || state.dir !== "desc") {
      params.set("sort", state.sort);
      params.set("dir", state.dir);
    }
    if (state.selected) params.set("p", state.selected);
    var next = params.toString();
    if (next !== window.location.hash.replace(/^#/, "")) {
      try {
        history.replaceState(null, "", next ? "#" + next : window.location.pathname + window.location.search);
      } catch (err) {
        window.location.hash = next;
      }
    }
  }

  function pool() {
    return state.view === "trading" ? DATA.live : DATA.rows;
  }

  function options(list, field) {
    var seen = {};
    list.forEach(function (row) {
      if (field === "chains") {
        (row.chains || []).forEach(function (chain) { seen[chain] = true; });
      } else if (row[field]) {
        seen[row[field]] = true;
      }
    });
    return Object.keys(seen).sort(function (a, b) { return a < b ? -1 : a > b ? 1 : 0; });
  }

  function matches(row) {
    if (state.category !== "all" && row.category !== state.category) return false;
    if (state.chain !== "all" && (row.chains || []).indexOf(state.chain) < 0) return false;
    if (state.view === "ranked") {
      if (state.scope === "watch" && !row.on_watchlist) return false;
      if (state.scope === "early" && row.on_watchlist) return false;
    }
    if (state.scope === "up" && !(row.change_7d > 0)) return false;
    if (state.scope === "down" && !(row.change_7d < 0)) return false;
    if (state.q) {
      var hay = (row.name + " " + row.slug + " " + (row.category || "") + " " + (row.symbol || "")).toLowerCase();
      if (hay.indexOf(state.q.toLowerCase()) < 0) return false;
    }
    return true;
  }

  function nullSink(value, dir) {
    if (value === null || value === undefined || !isFinite(value)) return dir === "asc" ? Infinity : -Infinity;
    return value;
  }

  function sorted(rows) {
    var dir = state.dir === "asc" ? 1 : -1;
    var key = state.sort;
    return rows.slice().sort(function (a, b) {
      var av;
      var bv;
      if (key === "name" || key === "category" || key === "symbol") {
        av = (key === "name" ? a.name : key === "symbol" ? (a.symbol || "") : (a.category || "")).toLowerCase();
        bv = (key === "name" ? b.name : key === "symbol" ? (b.symbol || "") : (b.category || "")).toLowerCase();
        if (av < bv) return -dir;
        if (av > bv) return dir;
      } else if (key === "rank") {
        av = a.rank;
        bv = b.rank;
      } else if (key === "tvl") {
        av = a.tvl_usd;
        bv = b.tvl_usd;
      } else if (key === "change") {
        av = nullSink(a.change_7d, state.dir);
        bv = nullSink(b.change_7d, state.dir);
      } else if (key === "age") {
        av = nullSink(a.age_days, state.dir);
        bv = nullSink(b.age_days, state.dir);
      } else if (key === "mcap") {
        av = nullSink(a.mcap_usd, state.dir);
        bv = nullSink(b.mcap_usd, state.dir);
      } else {
        av = a.implied_value_usd;
        bv = b.implied_value_usd;
      }
      if (typeof av === "number" && av !== bv) return av < bv ? -dir : dir;
      if (a.slug < b.slug) return -1;
      if (a.slug > b.slug) return 1;
      return 0;
    });
  }

  function setSort(key) {
    if (state.sort === key) state.dir = state.dir === "desc" ? "asc" : "desc";
    else {
      state.sort = key;
      state.dir = key === "name" || key === "category" || key === "symbol" ? "asc" : "desc";
    }
    writeHash();
    render();
  }

  function head(label, key, numeric) {
    var sort = state.sort === key ? (state.dir === "asc" ? "ascending" : "descending") : "none";
    return el("th", { class: numeric ? "num" : "" }, el("button", {
      type: "button",
      "aria-sort": sort,
      text: label,
      onclick: function () { setSort(key); }
    }));
  }

  function selectBox(label, value, choices, onchange) {
    var node = el("select", { "aria-label": label, onchange: onchange });
    node.appendChild(el("option", { value: "all", text: label }));
    choices.forEach(function (choice) {
      var opt = el("option", { value: choice, text: choice });
      if (choice === value) opt.selected = true;
      node.appendChild(opt);
    });
    if (value === "all") node.value = "all";
    return node;
  }

  function chip(label, scope) {
    return el("button", {
      type: "button",
      text: label,
      "aria-pressed": state.scope === scope ? "true" : "false",
      onclick: function () {
        state.scope = scope;
        writeHash();
        render();
      }
    });
  }

  function renderDetail(row) {
    if (!row) return null;
    if (state.view === "trading") {
      var ratio = row.mcap_usd && row.tvl_usd ? (row.mcap_usd / row.tvl_usd) : null;
      return el("aside", { class: "detail", id: "detail" },
        el("button", { class: "close", type: "button", text: "Close", onclick: function () { state.selected = null; writeHash(); render(); } }),
        el("p", { class: "kicker", text: "Already trading · not ranked" }),
        el("h2", { text: row.name }),
        el("p", { class: "implied", text: full(row.mcap_usd) }, el("small", { text: "Market cap on this snapshot, not an implied launch value" })),
        el("div", { class: "factors" },
          factor("TVL", money(row.tvl_usd), row.category || "No category"),
          factor("Symbol", row.symbol || "—", "Token already recorded"),
          factor("7-day TVL", pct(row.change_7d), (row.chains || []).slice(0, 3).join(", ") || "No chain listed"),
          factor("Mcap / TVL", ratio === null ? "n/a" : ratio.toFixed(3), "Feeds the category anchor")
        ),
        el("p", { class: "note", text: row.name + " records a token" + (row.symbol ? " (" + row.symbol + ")" : "") + ". Meridian does not rank it and does not invent a farm for a token that already trades. Its market cap, when present, is one of the ratios behind the pre-token anchor." })
      );
    }

    var model = horizonValue(row);
    var agrees = model.implied === row.implied_value_usd;
    var shift = row.tvl_rank - row.rank;
    var shiftText = shift === 0
      ? "Same place as a sort by TVL alone."
      : "TVL rank " + row.tvl_rank + ". Growth and tenure move it " + Math.abs(shift) + (shift > 0 ? " places above" : " places below") + " a TVL sort.";
    var peers = row.peer_n === 1 ? "1 live peer" : row.peer_n + " live peers";
    return el("aside", { class: "detail split", id: "detail" },
      el("div", { class: "brief" },
        el("div", { class: "brief-top" },
          el("p", { class: "kicker", text: "Rank " + row.rank + (row.on_watchlist ? " · watchlist" : " · below the floor") }),
          el("button", { class: "close", type: "button", text: "Close", onclick: function () { state.selected = null; writeHash(); render(); } })
        ),
        el("h2", { text: row.name }),
        el("p", { class: "implied", text: full(row.implied_value_usd) }, el("small", { text: "Implied launch value · horizon-2" })),
        el("p", { class: "move", text: shiftText }),
        el("div", { class: "factors" },
          factor("TVL", money(row.tvl_usd), row.category || "No category"),
          factor("Anchor", row.anchor.toFixed(3), peers + " · median " + row.peer_median.toFixed(3)),
          factor("Growth", row.growth.toFixed(3), "7-day " + pct(row.change_7d)),
          factor("Tenure", row.tenure.toFixed(3), ageText(row.age_days) + " listed, no token recorded")
        ),
        el("p", { class: "eq", text: money(row.tvl_usd) + " × " + row.anchor.toFixed(3) + " × " + row.growth.toFixed(3) + " × " + row.tenure.toFixed(3) + " = " + full(row.implied_value_usd) }),
        el("p", { class: "check", text: agrees ? "Recomputed here: matches the board." : "Recomputed here: " + full(model.implied) }),
        el("p", { class: "note", text: "Records no token: no CoinGecko id and no symbol. This figure is Meridian's claim from the snapshot, not a market price, and it does not predict that a token will be issued." })
      ),
      el("div", { class: "plan" },
        el("h3", { text: "Farm plan" }),
        el("div", {}, row.farm_steps.map(function (step, index) {
          var parts = splitStep(step);
          var n = index + 1;
          return el("div", { class: "step" },
            el("i", { text: n < 10 ? "0" + n : String(n) }),
            el("div", {},
              el("p", { text: parts.body }),
              el("div", { class: "meta" }, el("span", { text: "Cost " + parts.cost }), el("span", { text: "Time " + parts.time }))
            )
          );
        }))
      )
    );
  }

  function factor(label, value, hint) {
    return el("div", {}, el("span", { text: label }), el("b", { text: value }), el("span", { text: hint }));
  }

  function render() {
    var list = pool();
    var shown = sorted(list.filter(matches));
    var selected = state.selected ? shown.find(function (row) { return row.slug === state.selected; }) || list.find(function (row) { return row.slug === state.selected; }) : null;
    if (selected && !shown.some(function (row) { return row.slug === selected.slug; })) selected = null;

    var rankedHeads = el("tr", {},
      head("#", "rank", true),
      head("Protocol", "name", false),
      head("Category", "category", false),
      head("TVL", "tvl", true),
      head("7d", "change", true),
      head("Age", "age", true),
      head("Implied", "implied", true)
    );
    var liveHeads = el("tr", {},
      head("Protocol", "name", false),
      head("Symbol", "symbol", false),
      head("Category", "category", false),
      head("TVL", "tvl", true),
      head("Market cap", "mcap", true),
      head("7d", "change", true)
    );

    var body = el("tbody", {});
    if (state.view === "trading") {
      shown.forEach(function (row) {
        body.appendChild(el("tr", {
          onclick: function () { state.selected = row.slug; writeHash(); render(); },
          class: selected && selected.slug === row.slug ? "pick" : ""
        },
          el("td", { text: row.name, class: "name" }),
          el("td", { text: row.symbol || "—", class: "num" }),
          el("td", { text: row.category || "—" }),
          el("td", { text: money(row.tvl_usd), class: "num" }),
          el("td", { text: full(row.mcap_usd), class: "num" }),
          el("td", { text: pct(row.change_7d), class: "num " + (row.change_7d > 0 ? "up" : row.change_7d < 0 ? "down" : "") })
        ));
      });
    } else {
      shown.forEach(function (row) {
        var changeClass = row.change_7d > 0 ? "up" : row.change_7d < 0 ? "down" : "";
        body.appendChild(el("tr", {
          onclick: function () { state.selected = row.slug; writeHash(); render(); },
          class: selected && selected.slug === row.slug ? "pick" : ""
        },
          el("td", { text: String(row.rank), class: "num" }),
          el("td", { class: "name" }, row.name, row.on_watchlist ? el("span", { class: "watch", text: "watch" }) : null),
          el("td", { text: row.category || "—" }),
          el("td", { text: money(row.tvl_usd), class: "num" }),
          el("td", { text: pct(row.change_7d), class: "num " + changeClass }),
          el("td", { text: ageText(row.age_days), class: "num" }),
          el("td", { text: money(row.implied_value_usd), class: "num" })
        ));
      });
    }

    var scopes = state.view === "trading"
      ? [chip("All", "all"), chip("Rising", "up"), chip("Falling", "down")]
      : [chip("All", "all"), chip("Watchlist", "watch"), chip("Below floor", "early"), chip("Rising", "up"), chip("Falling", "down")];

    root.replaceChildren(el("div", { class: "desk" },
      el("header", { class: "top" },
        el("div", {},
          el("div", { class: "mark", text: "Meridian" }),
          el("p", { class: "sub", text: "Not ranked: " + DATA.trading_size + " already record a token, " + DATA.product_size + " are wrapped, staked or bridged, " + DATA.withheld_size + " sit above the floor but off the watchlist." })
        ),
        el("div", { class: "asof" },
          el("b", { text: dateLabel(DATA.as_of) }),
          el("span", { text: DATA.model_version + " · global anchor " + DATA.global_median.toFixed(3) })
        )
      ),
      el("p", { class: "formula" },
        el("strong", { text: "Implied = TVL × anchor × growth × tenure. " }),
        "Anchor is the snapshot's own market-cap-to-TVL median for protocols that already trade, shrunk toward the global median. Growth damps the seven-day TVL change. Tenure rises with how long the protocol has been listed while it still records no token. No name is special-cased."
      ),
      el("section", { class: "stats" },
        el("div", { class: "stat" }, el("b", { text: DATA.watchlist_size + "/" + DATA.watchlist_size }), el("span", { text: "Watchlist covered" })),
        el("div", { class: "stat" }, el("b", { text: String(DATA.board_size) }), el("span", { text: "Ranked, no token recorded" })),
        el("div", { class: "stat" }, el("b", { text: String(DATA.early_size) }), el("span", { text: "Below the $" + Math.round(DATA.floor_usd / 1e6) + "M floor" })),
        el("div", { class: "stat" }, el("b", { text: String(DATA.trading_size + DATA.product_size + DATA.withheld_size) }), el("span", { text: "Set aside, not ranked" }))
      ),
      el("div", { class: "controls" },
        el("div", { class: "view" },
          el("button", {
            type: "button",
            text: "Ranked",
            "aria-pressed": state.view === "ranked" ? "true" : "false",
            onclick: function () {
              state.view = "ranked";
              state.sort = "implied";
              state.dir = "desc";
              state.selected = null;
              writeHash();
              render();
            }
          }),
          el("button", {
            type: "button",
            text: "Already trading",
            "aria-pressed": state.view === "trading" ? "true" : "false",
            onclick: function () {
              state.view = "trading";
              state.sort = "mcap";
              state.dir = "desc";
              state.scope = state.scope === "watch" || state.scope === "early" ? "all" : state.scope;
              state.selected = null;
              writeHash();
              render();
            }
          })
        ),
        el("input", {
          type: "search",
          placeholder: "Filter by name",
          value: state.q,
          "aria-label": "Filter by name",
          oninput: function (event) {
            state.q = event.target.value;
            writeHash();
            render();
          }
        }),
        selectBox("All categories", state.category, options(list, "category"), function (event) {
          state.category = event.target.value;
          writeHash();
          render();
        }),
        selectBox("All chains", state.chain, options(list, "chains"), function (event) {
          state.chain = event.target.value;
          writeHash();
          render();
        }),
        el("div", { class: "seg" }, scopes),
        el("div", { class: "count", text: shown.length + " of " + list.length })
      ),
      el("div", { class: "stage" },
        el("div", { class: "board", id: "rows" },
          shown.length === 0
            ? el("p", { class: "empty", text: "No protocol matches this filter." })
            : el("table", {}, el("thead", {}, state.view === "trading" ? liveHeads : rankedHeads), body)
        ),
        renderDetail(selected)
      )
    ));

    var search = root.querySelector("input");
    if (search && document.activeElement && document.activeElement.getAttribute("aria-label") === "Filter by name") {
      var pos = state.q.length;
      search.focus();
      if (search.setSelectionRange) search.setSelectionRange(pos, pos);
    }
  }

  readHash();
  render();
  window.addEventListener("hashchange", function () {
    readHash();
    render();
  });
})();
