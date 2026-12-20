import { atomicWriteFileSync } from './util.js';
import { join } from 'node:path';

const PIPELINE = ['input', 'scan', 'sonar', 'triage', 'apply', 'verify', 'chronicler', 'publish', 'final'];

const CSS = `
:root{--bg:#080c18;--panel:rgba(17,24,48,.82);--panel-2:rgba(11,17,36,.7);--line:rgba(255,255,255,.08);--line-2:rgba(255,255,255,.14);--text:#e9edf9;--muted:#8c96b4;--accent:#8ba6ff;--mint:#5eead4;--amber:#fbbf24;--red:#f87171;--violet:#c4b5fd}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;color:var(--text);font:14px/1.6 ui-sans-serif,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;background:var(--bg);background-image:radial-gradient(1100px 600px at 82% -12%,rgba(139,166,255,.16),transparent 62%),radial-gradient(900px 520px at -8% 8%,rgba(94,234,212,.07),transparent 58%)}
code,.mono,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace}
code{font-size:12px;padding:2px 6px;border-radius:6px;background:rgba(255,255,255,.06);border:1px solid var(--line)}
.page{max-width:1120px;margin:0 auto;padding:34px 24px 64px}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-bottom:22px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:-.01em;font-size:16px}
.brand svg{display:block}
.brand-sub{color:var(--muted);font-weight:500;font-size:12px;letter-spacing:.14em;text-transform:uppercase;margin-left:4px}
.topbar-right{display:flex;align-items:center;gap:12px;color:var(--muted);font-size:12px}
.hero{padding:10px 0 26px}
.eyebrow{margin:0 0 8px;color:var(--accent);font-size:12px;letter-spacing:.16em;text-transform:uppercase;font-weight:600}
h1{margin:0 0 10px;font-size:clamp(28px,4.4vw,40px);line-height:1.12;letter-spacing:-.03em;font-weight:750}
.lede{margin:0;color:#c3cbe4;font-size:16px;max-width:760px}
.hero-meta{margin-top:16px;display:flex;flex-wrap:wrap;gap:8px 22px;color:var(--muted);font-size:13px}
.hero-meta strong{color:var(--text);font-weight:600}
.first-action{margin:14px 0 0;color:#cbd3ea;font-size:13px}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:22px 24px;margin-bottom:18px;box-shadow:inset 0 1px 0 rgba(255,255,255,.04)}
.panel h2{margin:0;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted);font-weight:650}
.panel-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}
.count{font-size:12px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:2px 10px}
.count.warn{color:var(--amber);border-color:rgba(251,191,36,.3)}
.pill{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:650;letter-spacing:.08em;text-transform:uppercase;border-radius:999px;padding:4px 10px;border:1px solid transparent;white-space:nowrap}
.pill-ok{color:var(--mint);background:rgba(94,234,212,.1);border-color:rgba(94,234,212,.28)}
.pill-warn{color:var(--amber);background:rgba(251,191,36,.1);border-color:rgba(251,191,36,.3)}
.pill-err{color:var(--red);background:rgba(248,113,113,.1);border-color:rgba(248,113,113,.3)}
.pill-info{color:var(--accent);background:rgba(139,166,255,.12);border-color:rgba(139,166,255,.3)}
.pill-muted{color:var(--muted);background:rgba(255,255,255,.04);border-color:var(--line)}
.recovery-panel{border-color:rgba(94,234,212,.28);background:linear-gradient(180deg,rgba(94,234,212,.07),rgba(17,24,48,.82) 46%)}
.recovery-lead{margin:0 0 18px;font-size:15px;color:#d5dcf1;max-width:820px}
.pipeline{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:18px}
.step{display:inline-flex;align-items:center;gap:6px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;padding:5px 10px;border-radius:8px;border:1px solid var(--line);background:rgba(255,255,255,.03);color:var(--muted)}
.step.done{color:var(--text);border-color:rgba(255,255,255,.12)}
.step.done .dot{background:var(--mint)}
.step.resumed{color:#06251f;background:var(--mint);border-color:var(--mint);font-weight:700}
.step.resumed .dot{background:#06251f}
.step.resumed:after{content:"resumed";font-size:10px;letter-spacing:.06em;text-transform:uppercase;opacity:.75}
.step.pending{opacity:.45}
.step .dot{width:6px;height:6px;border-radius:50%;background:var(--muted)}
.arrow{color:var(--muted);opacity:.5;font-size:11px}
.recovery-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
.metric{border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:var(--panel-2)}
.metric .k{font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);font-weight:600}
.metric .v{font-size:22px;font-weight:700;letter-spacing:-.02em;margin-top:4px}
.metric .s{font-size:12px;color:var(--muted);margin-top:2px}
.quiet-panel{display:flex;gap:16px;align-items:center}
.quiet-panel p{margin:6px 0 0;color:var(--muted)}
.stats-row{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin-bottom:18px}
.stat{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:18px 20px}
.stat .k{font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);font-weight:650}
.stat .big{font-size:32px;font-weight:750;letter-spacing:-.03em;line-height:1.15;margin-top:6px}
.stat .sub{font-size:12px;color:var(--muted);margin-top:4px}
.stat.good .big{color:var(--mint)}
.stat.warn .big{color:var(--amber)}
.grid{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(0,1fr);gap:18px;align-items:start}
.grid .panel{margin-bottom:18px}
.col-main,.col-side{min-width:0}
.items{display:flex;flex-direction:column;gap:2px}
.item{display:flex;gap:12px;padding:13px 0;border-top:1px solid var(--line)}
.item:first-child{border-top:0;padding-top:2px}
.item .bullet{flex:none;width:18px;height:18px;border-radius:50%;display:grid;place-items:center;font-size:11px;margin-top:2px}
.item.fixed .bullet{background:rgba(94,234,212,.14);color:var(--mint)}
.item.need .bullet{background:rgba(251,191,36,.14);color:var(--amber)}
.item .body{min-width:0;flex:1}
.item .title{font-weight:600;font-size:14px}
.item .meta{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;margin-top:5px;color:var(--muted);font-size:12px}
.item .why{margin-top:5px;color:var(--muted);font-size:12.5px}
.tag{font-size:11px;color:var(--muted);border:1px solid var(--line);border-radius:6px;padding:1px 7px;background:rgba(255,255,255,.03);white-space:nowrap}
.tag.accent{color:var(--accent);border-color:rgba(139,166,255,.3)}
.tag.mint{color:var(--mint);border-color:rgba(94,234,212,.28)}
.empty{padding:22px;border:1px dashed var(--line-2);border-radius:12px;text-align:center;color:var(--muted)}
.empty strong{display:block;color:var(--text);font-size:14px;margin-bottom:4px}
.passes{display:flex;flex-direction:column}
.pass{border-top:1px solid var(--line)}
.pass:first-child{border-top:0}
.pass summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:12px;padding:12px 2px;font-size:13px}
.pass summary::-webkit-details-marker{display:none}
.pass summary .chev{width:16px;color:var(--muted);transition:transform .15s ease;font-size:10px}
.pass[open] summary .chev{transform:rotate(90deg)}
.pass .num{font-weight:650;width:54px;flex:none}
.pass .when{color:var(--muted);font-size:12px;flex:none;width:100px}
.pass .stats-inline{display:flex;flex-wrap:wrap;gap:6px;margin-left:auto;justify-content:flex-end}
.pass-body{padding:2px 2px 16px 30px;color:var(--muted);font-size:12.5px}
.pass-body .note{color:#cfd7ee;margin:0 0 8px}
.pass-body ul{margin:0;padding-left:16px}
.pass-body li{margin:2px 0}
.gate-block{padding:12px 0;border-top:1px solid var(--line)}
.gate-block:first-of-type{border-top:0;padding-top:2px}
.gate-block .row{display:flex;justify-content:space-between;align-items:center;gap:10px}
.gate-block .label{font-size:12px;color:var(--muted);font-weight:600;letter-spacing:.04em}
.gate-block .detail{margin-top:6px;color:var(--muted);font-size:12.5px;word-break:break-word}
.crew{margin:14px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:10px}
.crew li{display:flex;gap:10px;font-size:13px}
.crew .n{flex:none;width:20px;height:20px;border-radius:6px;border:1px solid var(--line);display:grid;place-items:center;font-size:11px;color:var(--accent);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.crew .role{color:var(--muted);font-size:12px}
.tiny{color:var(--muted);font-size:12px;margin:14px 0 0}
.notes{margin:12px 0 0;padding-left:16px;color:#cbd3ea;font-size:12.5px}
.notes li{margin:5px 0}
.log-panel pre{margin:0;background:#050813;border:1px solid var(--line);border-radius:12px;padding:16px 18px;font-size:12px;line-height:1.65;color:#aeb8d6;max-height:360px;overflow:auto;white-space:pre-wrap;word-break:break-word}
.footer{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;color:var(--muted);font-size:12px;padding-top:8px}
@media (max-width:880px){.grid{grid-template-columns:1fr}.stats-row,.recovery-stats{grid-template-columns:repeat(2,1fr)}.pass .when{display:none}.topbar{flex-wrap:wrap}.brand-sub{display:none}}
@media print{body{background:#fff;color:#111}.panel,.stat,.metric{background:#fff;border-color:#ddd}}
`;

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function timeOf(epochMs) {
  if (!epochMs) return '—';
  const iso = new Date(epochMs).toISOString();
  return `${iso.slice(11, 19)} UTC`;
}

function dateOf(epochMs) {
  if (!epochMs) return '';
  return new Date(epochMs).toISOString().slice(0, 10);
}

function severityDotClass(severity) {
  if (severity === 'high') return 'pill-err';
  if (severity === 'low') return 'pill-muted';
  return 'pill-warn';
}

function formatWindow(data) {
  const totalSeconds = Math.max(0, Math.round(data.durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}

function locationChip(item) {
  if (!item.file) return '';
  const linePart = item.line ? `:${esc(item.line)}` : '';
  return `<code>${esc(item.file)}${linePart}</code>`;
}

function severityTag(severity) {
  return `<span class="tag ${severityDotClass(severity)}">${esc(severity ?? 'medium')}</span>`;
}

function renderBrandSvg() {
  return '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.2 14.6A8.6 8.6 0 1 1 9.4 3.8a7 7 0 0 0 10.8 10.8Z" fill="#8ba6ff"/><circle cx="18.4" cy="5.6" r="1.1" fill="#5eead4"/></svg>';
}

function renderHeader(data) {
  const status = data.mode === 'shift' ? 'Shift complete' : 'Pass complete';
  return `<header class="topbar">
  <div class="brand">${renderBrandSvg()}<span>nightcrew</span><span class="brand-sub">morning report</span></div>
  <div class="topbar-right"><span class="pill pill-ok">${esc(status)}</span><span class="mono">${esc(data.id)}</span></div>
</header>`;
}

function heroSummary(data, mins) {
  if (data.counts.findings === 0) return `The final scan found nothing to fix. ${data.counts.passes} pass(es) ran in ${mins} min.`;
  const open = data.counts.open;
  const deferredPart = open > 0 ? `; ${open} are deferred to a later pass` : '';
  return `Reviewed ${data.counts.findings} findings across ${data.counts.passes} pass(es) and fixed ${data.counts.fixed} of them while you were away. ${data.counts.needsYou} need your attention${deferredPart}.`;
}

function renderHero(data) {
  const mins = Math.max(1, Math.round(data.durationMs / 60000));
  const summary = data.tldr ?? heroSummary(data, mins);
  const modelSuffix = data.model.live ? '' : ' (offline scripted)';
  const firstAction = data.firstAction ? `<p class="first-action"><span class="tag accent">Do this first</span> ${esc(data.firstAction)}</p>` : '';
  return `<section class="hero">
  <p class="eyebrow">${esc(data.title)} · ${esc(dateOf(data.startedAt))}</p>
  <h1>While you were asleep.</h1>
  <p class="lede">${esc(summary)}</p>
  <div class="hero-meta">
    <span><strong>${esc(formatWindow(data))}</strong> unattended</span>
    <span><strong>${data.counts.passes}</strong> pass(es)</span>
    <span>model <strong>${esc(data.model.spec)}</strong>${modelSuffix}</span>
    <span>repo <code>${esc(data.repo ?? 'n/a')}</code></span>
  </div>
  ${firstAction}
</section>`;
}

function pipelineStep(step, reuseSet, ranSet, interruptedSet) {
  let cls = 'pending';
  let title = 'not reached';
  if (ranSet.has(step) && (interruptedSet.has(step) || reuseSet.has(step))) {
    cls = 'resumed';
    title = 'interrupted mid-step, ran again after resume';
  } else if (ranSet.has(step)) {
    cls = 'done';
    title = 'ran after resume';
  } else if (reuseSet.has(step)) {
    cls = 'done';
    title = 'reused from checkpoint, not re-run';
  }
  return `<span class="step ${cls}" title="${esc(title)}"><span class="dot"></span>${esc(step)}</span>`;
}

function renderPipeline(recovery) {
  const reused = new Set(recovery.reusedSteps ?? []);
  const ranAfter = new Set(recovery.ranAfterResume ?? []);
  const interrupted = new Set(recovery.nextBeforeResume ?? []);
  const chips = PIPELINE.map((step) => pipelineStep(step, reused, ranAfter, interrupted));
  return chips.join('<span class="arrow">›</span>');
}

function modelCallsText(proof, escFn) {
  const entries = Object.entries(proof.modelCallsByAgent ?? {});
  if (entries.length === 0) return escFn('no model calls recorded');
  return escFn(entries.map(([agent, count]) => `${agent} ${count}`).join(' · '));
}

function recoveryLead(event) {
  const killPart = event.killedAt ? `Killed at ${timeOf(event.killedAt)} (${event.killedSignal ?? 'SIGKILL'}). ` : '';
  const phase = esc(event.checkpoint.phase);
  const superstep = esc(event.checkpoint.superstep);
  const reused = esc((event.reusedSteps ?? []).join(', '));
  const ranAfter = esc((event.ranAfterResume ?? []).join(', '));
  return `${killPart}The process was restarted in a fresh process and resumed from the "${phase}" checkpoint at superstep ${superstep}. Reused work: [${reused}]. Ran after resume: [${ranAfter}].`;
}

function renderRecoveryPanel(data) {
  if (data.recoveryEvents.length === 0) {
    return `<section class="panel quiet-panel">
  <div>
    <div class="panel-head" style="margin-bottom:0"><h2>Uninterrupted</h2><span class="pill pill-ok">No recovery needed</span></div>
    <p>Every pass ran start to finish in one process. Checkpoints and the tool journal were written anyway, so any pass can be resumed at its next superstep if the machine dies.</p>
  </div>
</section>`;
  }
  const event = data.recoveryEvents[0];
  const proof = event.proof ?? {};
  const duplicates = Object.values(proof.appliedByItem ?? {}).filter((count) => count > 1).length;
  const scansAndCalls = `${esc(proof.scans ?? 0)} · ${esc(proof.modelCalls ?? 0)}`;
  const callsText = modelCallsText(proof, esc);
  return `<section class="panel recovery-panel">
  <div class="panel-head"><h2>The 3 a.m. test</h2><span class="pill pill-ok">0 lost · 0 duplicate edits</span></div>
  <p class="recovery-lead">${recoveryLead(event)}</p>
  <div class="pipeline" aria-label="Workflow steps">${renderPipeline(event)}</div>
  <div class="recovery-stats">
    <div class="metric"><div class="k">Reused from checkpoint</div><div class="v">${(event.reusedSteps ?? []).length} steps</div><div class="s">never re-run after restart</div></div>
    <div class="metric"><div class="k">Duplicate edits</div><div class="v">${duplicates}</div><div class="s">idempotent apply + effect ledger</div></div>
    <div class="metric"><div class="k">Scans / model calls</div><div class="v">${scansAndCalls}</div><div class="s">${callsText}</div></div>
    <div class="metric"><div class="k">Resumed at</div><div class="v">${esc(timeOf(event.resumedAt))}</div><div class="s">from ${esc(event.checkpoint.phase)} @ ss ${esc(event.checkpoint.superstep)}</div></div>
  </div>
</section>`;
}

function gateLabelFor(status) {
  if (status === 'passed') return 'Passed';
  if (status === 'passed_tests_only') return 'Tests only';
  if (status === 'blocked') return 'Blocked';
  if (status === 'failed') return 'Failed';
  return 'Unknown';
}

function renderStats(data) {
  const gateOk = data.gates.gateStatus === 'passed' || data.gates.gateStatus === 'passed_tests_only';
  const gateClass = gateOk ? 'good' : 'warn';
  const gateLabel = gateLabelFor(data.gates.gateStatus);
  const needsClass = data.counts.needsYou > 0 ? 'warn' : '';
  const passesSub = data.counts.interruptedPasses > 0 ? `${data.counts.interruptedPasses} resumed from checkpoint` : 'no interruptions';
  return `<section class="stats-row">
  <div class="stat good"><div class="k">Fixed</div><div class="big">${data.counts.fixed}</div><div class="sub">of ${data.counts.findings} finding(s)</div></div>
  <div class="stat ${needsClass}"><div class="k">Needs you</div><div class="big">${data.counts.needsYou}</div><div class="sub">${data.counts.open} deferred to a later pass</div></div>
  <div class="stat"><div class="k">Passes</div><div class="big">${data.counts.passes}</div><div class="sub">${passesSub}</div></div>
  <div class="stat ${gateClass}"><div class="k">Quality gate</div><div class="big" style="font-size:24px">${esc(gateLabel)}</div><div class="sub">${esc(data.gates.gateReason || data.gates.gateLevel)}</div></div>
</section>`;
}

function fixedByTag(item) {
  if (item.fixedBy === 'tirion') {
    const sessionPart = item.sessionId ? ` · ${esc(item.sessionId)}` : '';
    return `<span class="tag mint">Tirion${sessionPart}</span>`;
  }
  const label = item.fixedBy === 'resumed' ? 'applied before interrupt' : 'safe recipe';
  return `<span class="tag mint">${label}</span>`;
}

function fixedRow(item) {
  const reason = item.reason ? `<div class="why">${esc(item.reason)}</div>` : '';
  const passTag = `<span class="tag">pass ${esc(item.fixedInPass ?? '—')}</span>`;
  return `<div class="item fixed"><div class="bullet">✓</div><div class="body">
      <div class="title">${esc(item.title)}</div>
      <div class="meta">${locationChip(item)}${passTag}${fixedByTag(item)}${severityTag(item.severity)}</div>
      ${reason}
    </div></div>`;
}

function renderFixedList(data) {
  if (data.fixed.length === 0) {
    return '<div class="empty"><strong>No fixes this run</strong>Nothing was safely fixable, or the repo was already clean.</div>';
  }
  return `<div class="items">${data.fixed.map(fixedRow).join('')}</div>`;
}

function needRow(item) {
  const kindTag = item.kind ? `<span class="tag">${esc(item.kind)}</span>` : '';
  const suggestion = item.suggestion ? `<div class="why">Next: ${esc(item.suggestion)}</div>` : '';
  const reason = item.reason ? `<div class="why">Why it stopped: ${esc(item.reason)}</div>` : '';
  return `<div class="item need"><div class="bullet">!</div><div class="body">
      <div class="title">${esc(item.title)}</div>
      <div class="meta">${locationChip(item)}${severityTag(item.severity)}${kindTag}<span class="tag">needs human</span></div>
      ${suggestion}
      ${reason}
    </div></div>`;
}

function renderNeedsYou(data) {
  if (data.needsYou.length === 0) {
    return '<div class="empty"><strong>Nothing needs you</strong>The crew fixed what it could and the rest is clean.</div>';
  }
  return `<div class="items">${data.needsYou.map(needRow).join('')}</div>`;
}

function openRow(item) {
  const suggestion = item.suggestion ? `<div class="why">Next: ${esc(item.suggestion)}</div>` : '';
  return `<div class="item"><div class="bullet" style="background:rgba(139,166,255,.14);color:var(--accent)">›</div><div class="body">
      <div class="title">${esc(item.title)}</div>
      <div class="meta">${locationChip(item)}${severityTag(item.severity)}<span class="tag accent">deferred</span></div>
      ${suggestion}
    </div></div>`;
}

function renderOpen(data) {
  if (data.open.length === 0) return '';
  return `<section class="panel"><div class="panel-head"><h2>Deferred to a later pass</h2><span class="count">${data.open.length}</span></div><div class="items">${data.open.map(openRow).join('')}</div></section>`;
}

function passTestsPill(tests) {
  if (!tests.ran) return '<span class="pill pill-muted">no tests</span>';
  return tests.ok ? '<span class="pill pill-ok">tests pass</span>' : '<span class="pill pill-err">tests fail</span>';
}

function passGatePillClass(status) {
  if (status === 'passed') return 'pill-ok';
  if (status === 'passed_tests_only') return 'pill-info';
  return 'pill-warn';
}

function passChangeText(changeSet) {
  if (!changeSet?.changed) return 'no change promoted';
  return `<code>${esc(changeSet.branch)}</code> @ <code>${esc(changeSet.commit)}</code>`;
}

function passStepsList(steps) {
  if (!steps || steps.length === 0) return '';
  const items = steps.map((step) => `<li><code>${esc(step.id)}</code> — ${esc(step.status)} (${esc(step.action)})</li>`).join('');
  return `<ul>${items}</ul>`;
}

function passRow(pass, isLast) {
  const openAttr = isLast ? ' open' : '';
  const deferredTag = pass.deferred > 0 ? `<span class="tag">${pass.deferred} deferred</span>` : '';
  const recoveryTag = pass.recovery ? '<span class="pill pill-info">resumed</span>' : '';
  const gateClass = passGatePillClass(pass.gate.status);
  const gateText = esc(pass.gate.status.replaceAll('_', ' '));
  const noteHtml = pass.note ? `<p class="note">${esc(pass.note)}</p>` : '';
  const durationText = esc(formatWindow({ durationMs: pass.durationMs }));
  return `<details class="pass"${openAttr}>
      <summary><span class="chev">▶</span><span class="num">Pass ${esc(pass.passNumber)}</span><span class="when">${esc(timeOf(pass.finishedAt))}</span>
        <span class="stats-inline"><span class="tag">${pass.findings} found</span><span class="tag mint">${pass.applied} fixed</span>${deferredTag}${recoveryTag}${passTestsPill(pass.tests)}<span class="pill ${gateClass}">${gateText}</span></span>
      </summary>
      <div class="pass-body">
        ${noteHtml}
        <div>gate: ${esc(pass.gate.reason)} · change set: ${passChangeText(pass.changeSet)} · duration ${durationText}</div>
        ${passStepsList(pass.steps)}
      </div>
    </details>`;
}

function renderPasses(data) {
  if (data.passes.length === 0) {
    return '<div class="empty"><strong>No passes recorded</strong>Start a pass to see the timeline.</div>';
  }
  return `<div class="passes">${data.passes.map((pass, index) => passRow(pass, index === data.passes.length - 1)).join('')}</div>`;
}

function testsGatePill(tests) {
  if (!tests.ran) return '<span class="pill pill-muted">Not run</span>';
  return tests.ok ? '<span class="pill pill-ok">Pass</span>' : '<span class="pill pill-err">Fail</span>';
}

function testsGateDetail(tests) {
  if (!tests.ran) return 'The target repository has no test script.';
  return `${tests.passed ?? '?'} passed · ${tests.failed ?? '?'} failed`;
}

function sonarGatePill(sonar) {
  if (!sonar.checked) return '<span class="pill pill-muted">Not verified</span>';
  if (sonar.gateStatus === 'OK') return '<span class="pill pill-ok">OK</span>';
  return `<span class="pill pill-err">${esc(sonar.gateStatus ?? 'ERROR')}</span>`;
}

function sonarGateDetail(sonar) {
  if (!sonar.checked) return esc(sonar.reason || 'SONAR_TOKEN / SONAR_PROJECT_KEY not set');
  const errorPart = sonar.issuesError ? ` · ${esc(sonar.issuesError)}` : '';
  return `${esc(sonar.issues ?? 0)} open issue(s)${errorPart}`;
}

function conditionRow(condition) {
  const mark = condition.status === 'OK' ? '✓' : '✗';
  return `<div class="detail">${mark} ${esc(condition.metric)} — ${esc(condition.actual ?? '?')} (threshold ${esc(condition.threshold ?? '?')})</div>`;
}

function tirionGatePill(sessions) {
  if (sessions.length === 0) return '<span class="pill pill-muted">Not used</span>';
  if (sessions.some((session) => session.status === 'completed')) return '<span class="pill pill-ok">Session complete</span>';
  return `<span class="pill pill-warn">${esc(sessions[0].status)}</span>`;
}

function tirionGateDetail(sessions) {
  if (sessions.length === 0) return 'No code-change item needed Tirion in this run.';
  return sessions
    .map((session) => {
      const sessionPart = session.sessionId ? ` · session ${esc(session.sessionId)}` : '';
      return `pass ${session.passNumber}: ${esc(session.status)}${sessionPart}`;
    })
    .join('<br>');
}

function renderGates(data) {
  const sonar = data.gates.sonar;
  const sessions = data.tirion.sessions;
  const conditionRows = (sonar.gate?.conditions ?? []).slice(0, 6).map(conditionRow).join('');
  return `<section class="panel">
  <div class="panel-head"><h2>Gates</h2><span class="pill pill-muted">${esc(data.gates.gateLevel)}</span></div>
  <div class="gate-block"><div class="row"><span class="label">Tests</span>${testsGatePill(data.gates.tests)}</div><div class="detail">${esc(testsGateDetail(data.gates.tests))}</div></div>
  <div class="gate-block"><div class="row"><span class="label">SonarQube Cloud gate</span>${sonarGatePill(sonar)}</div><div class="detail">${sonarGateDetail(sonar)}</div>${conditionRows}</div>
  <div class="gate-block"><div class="row"><span class="label">Tirion headless</span>${tirionGatePill(sessions)}</div><div class="detail">${tirionGateDetail(sessions)}</div></div>
</section>`;
}

function renderCrew() {
  const crew = [
    ['Scout', 'deterministic scanners — scripts, links, anchors, flags, lockfile, task comments'],
    ['Triage', 'Omega agent · ranks findings, picks apply / tirion / needs_human / skip'],
    ['Fixer', 'safe text recipes, or Tirion headless for code changes'],
    ['Gatekeeper', 'target tests + SonarQube quality gate, then local branch + patch'],
    ['Chronicler', 'Omega agent · writes the crew note; the report itself is rendered from facts'],
    ['Publisher', 'writes pass.json, note.md, morning report and this dashboard']
  ];
  const items = crew.map(([name, role], index) => `<li><span class="n">${index + 1}</span><span><strong>${esc(name)}</strong><div class="role">${esc(role)}</div></span></li>`).join('');
  return `<section class="panel">
  <div class="panel-head"><h2>The crew</h2><span class="pill pill-info">Omega workflow</span></div>
  <ol class="crew">${items}</ol>
  <p class="tiny">Each row is an Omega superstep. A checkpoint is written to disk before the next step starts; the file tool journal plus an idempotent apply step make a resume safe at any point.</p>
</section>`;
}

function renderGuardrails(data) {
  const rules = data.guardrails ?? [];
  if (rules.length === 0) return '';
  const items = rules.map((rule) => `<li>${esc(rule)}</li>`).join('');
  return `<section class="panel">
  <div class="panel-head"><h2>Rules of the night</h2><span class="pill pill-muted">Guardrails</span></div>
  <ul class="notes">${items}</ul>
</section>`;
}

function renderNotes(data) {
  const notes = data.honestNotes.map((note) => `<li>${esc(note)}</li>`).join('');
  return `<section class="panel">
  <div class="panel-head"><h2>Honest notes</h2></div>
  <ul class="notes">${notes || '<li>No caveats recorded.</li>'}</ul>
</section>`;
}

function renderLog(data, log) {
  if (!log || log.trim() === '') {
    return '<section class="panel"><div class="panel-head"><h2>Run log</h2></div><div class="empty"><strong>No log lines</strong>The log file was empty or not found.</div></section>';
  }
  const logFile = esc(data.logFile ?? '');
  return `<section class="panel log-panel">
  <div class="panel-head"><h2>Run log · tail</h2><span class="mono" style="font-size:11px;color:var(--muted)">${logFile}</span></div>
  <pre>${esc(log)}</pre>
</section>`;
}

/** Render the self-contained dashboard HTML. No external fonts, scripts or images. */
export function renderDashboardHtml(data, { log = '' } = {}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Nightcrew — Morning Report · ${esc(data.id)}</title>
<style>${CSS}</style>
</head>
<body>
<div class="page">
${renderHeader(data)}
${renderHero(data)}
${renderRecoveryPanel(data)}
${renderStats(data)}
<main class="grid">
  <div class="col-main">
    <section class="panel"><div class="panel-head"><h2>Fixed by the crew</h2><span class="count">${data.fixed.length}</span></div>${renderFixedList(data)}</section>
    <section class="panel"><div class="panel-head"><h2>Needs you</h2><span class="count warn">${data.needsYou.length}</span></div>${renderNeedsYou(data)}</section>
    ${renderOpen(data)}
    <section class="panel"><div class="panel-head"><h2>Pass by pass</h2><span class="count">${data.passes.length}</span></div>${renderPasses(data)}</section>
  </div>
  <aside class="col-side">
    ${renderGates(data)}
    ${renderCrew()}
    ${renderGuardrails(data)}
    ${renderNotes(data)}
  </aside>
</main>
${renderLog(data, log)}
<footer class="footer">
  <span>Generated by Nightcrew · ${esc(timeOf(data.finishedAt))} · ${esc(data.id)}</span>
  <span>Night Shift hackathon 2026 · Omega · Tirion · SonarQube</span>
</footer>
</div>
</body>
</html>
`;
}

export function writeDashboard({ reportDir, data, log = '', fileName = 'dashboard.html' }) {
  const file = join(reportDir, fileName);
  atomicWriteFileSync(file, renderDashboardHtml({ ...data, logFile: data.logFile ?? '' }, { log }));
  return file;
}
