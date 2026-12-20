import { join } from 'node:path';
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  createProviderFromModel,
  defineWorkflow,
  inputStep,
  outputStep,
  toolStep
} from '@future-agi/omega-core';
import { functionModel } from '@future-agi/omega-core/testing';
import { createCrewTools } from './tools.js';
import { scriptedReportReply, scriptedTriageReply, triagePromptTemplate } from './triage.js';

export const TRIAGE_AGENT_ID = 'triage';
export const CHRONICLER_AGENT_ID = 'chronicler';

export const CHRONICLER_RULES = [
  'You are the Chronicler in Nightcrew, an overnight repository-care crew.',
  'Write the short crew note for the morning report in 2 to 4 plain-text sentences (under 80 words).',
  'Say what was fixed, what was skipped, and what needs a human. Be honest about failures and unchecked gates.',
  'Use only numbers that appear in FACTS_JSON. No headings, no bullet lists, no markdown.'
];

export function chroniclerPromptTemplate() {
  return ['[[CHRONICLER]]', ...CHRONICLER_RULES, 'FACTS_JSON: {{nodes.verify.content.reportFactsJson}}'].join('\n');
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('\n');
  }
  return '';
}

function lastUserText(request) {
  const messages = Array.isArray(request?.messages) ? request.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'user') return messageText(messages[index].content);
  }
  return '';
}

/**
 * `scripted` is a deterministic offline provider for tests, dry runs and the crash drill.
 * Everything else is a real Omega provider spec such as `ollama:qwen2.5:3b` or
 * `openai:gpt-4o-mini`; the shift command refuses to run 6 hours on `scripted` unless
 * `--offline-ok` is passed explicitly.
 */
export function createModelProvider({ modelSpec, ledger = null }) {
  if (modelSpec === 'scripted') {
    const provider = functionModel({
      id: 'scripted',
      respond: (request) => {
        const text = lastUserText(request);
        if (text.includes('[[TRIAGE]]')) {
          ledger?.record('model.call', { agent: TRIAGE_AGENT_ID, backend: 'scripted' });
          return scriptedTriageReply(text);
        }
        if (text.includes('[[CHRONICLER]]')) {
          ledger?.record('model.call', { agent: CHRONICLER_AGENT_ID, backend: 'scripted' });
          return scriptedReportReply(text);
        }
        return 'No agent marker in prompt.';
      }
    });
    return { provider, spec: 'scripted', live: false };
  }
  const provider = createProviderFromModel(modelSpec);
  return { provider, spec: modelSpec, live: true };
}

export function triageAgentSpec(model) {
  return {
    id: TRIAGE_AGENT_ID,
    name: 'Triage',
    instructions:
      'You triage deterministic repository-care findings. Choose apply, tirion, needs_human or skip for each finding and answer with one JSON object only.',
    model: model.id,
    tools: []
  };
}

export function chroniclerSpec(model) {
  return {
    id: CHRONICLER_AGENT_ID,
    name: 'Chronicler',
    instructions: CHRONICLER_RULES.join(' '),
    model: model.id,
    tools: []
  };
}

/** The Omega workflow for one pass: scan → sonar → triage → apply → verify → chronicle → publish. */
export function buildPassWorkflow({ tools, model }) {
  const [scanTool, sonarTool, applyTool, verifyTool, publishTool] = tools;
  const triageSpec = triageAgentSpec(model);
  const chronicler = chroniclerSpec(model);
  return defineWorkflow({
    id: 'nightcrew-pass',
    name: 'Nightcrew repository care pass',
    description: 'One checkpointed pass of the Nightcrew crew.',
    steps: [
      inputStep('input'),
      toolStep('scan', scanTool, {
        retry: { maxAttempts: 2, backoffMs: 250 }
      }),
      toolStep('sonar', sonarTool, {
        retry: { maxAttempts: 2, backoffMs: 500 },
        failOnError: false
      }),
      agentStep('triage', triageSpec, {
        input: triagePromptTemplate(),
        retry: { maxAttempts: 2, backoffMs: 1500 }
      }),
      toolStep('apply', applyTool, {
        arguments: {
          findings: '{{nodes.scan.content.findings}}',
          triageText: '{{nodes.triage.content}}',
          knownJson: '{{nodes.scan.content.knownJson}}'
        }
      }),
      toolStep('verify', verifyTool, {
        arguments: { applyResult: '{{nodes.apply.content}}' },
        retry: { maxAttempts: 2, backoffMs: 500 }
      }),
      agentStep('chronicler', chronicler, {
        input: chroniclerPromptTemplate(),
        retry: { maxAttempts: 2, backoffMs: 1500 }
      }),
      toolStep('publish', publishTool, {
        arguments: {
          scan: '{{nodes.scan.content}}',
          sonar: '{{nodes.sonar.content}}',
          applyResult: '{{nodes.apply.content}}',
          verify: '{{nodes.verify.content}}',
          reportText: '{{nodes.chronicler.content}}'
        }
      }),
      outputStep('final', { inputFrom: 'nodes.publish.content' })
    ]
  }).workflow;
}

/**
 * Build the runner for a pass. The tool journal is a file in the pass directory, so a
 * resumed process replays finished tool calls and lets an interrupted idempotent tool
 * run again safely.
 */
export function createCrew({ context, model }) {
  const tools = createCrewTools(context);
  const workflow = buildPassWorkflow({ tools, model: model.provider });
  const registry = new ToolRegistry();
  for (const definition of tools) registry.register(definition);
  const providers = new ProviderRegistry();
  providers.register(model.provider);
  const runtime = new OmegaRuntime({
    tools: registry,
    providers,
    ...(context.memory?.store ? { memory: context.memory.store } : {})
  });
  const journalStore = new FileOmegaDurableTaskJournalStore(join(context.passDir, 'journal.json'));
  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [triageAgentSpec(model.provider), chroniclerSpec(model.provider)],
    journal: { store: journalStore, runId: `${context.shiftId ?? 'single'}:${context.passId}` },
    onEvent: context.onEvent
  });
  return { workflow, runner, tools };
}
