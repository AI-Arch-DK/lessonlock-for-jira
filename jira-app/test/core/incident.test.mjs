import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UNREADABLE } from '../../src/core/aicontrols.js';
import { describeAudit } from '../../src/core/audit.js';
import {
  DEFAULT_INCIDENT_WORDS,
  describeIncidentMarkers,
  incidentAnswer,
  isIncident,
  MAX_INCIDENT_MARKERS,
  parseIncidentMarkers,
  readIncidentMarkers,
} from '../../src/core/incident.js';

const item = (issueType, labels = []) => ({ issueType, labels });
// The sample incident and change of the admin page (core/sample.js).
const SAMPLE_INCIDENT = item('Bug', ['incident', 'postmortem', 'lessonlock-sample']);
const SAMPLE_CHANGE = item('Task', ['lessonlock-sample']);

test('what counts as an incident: the default is the rule before the setting, word for word', () => {
  assert.deepEqual(DEFAULT_INCIDENT_WORDS, ['incident', 'postmortem', 'post-mortem', 'post-incident']);
  for (const [work, expected] of [
    [item('Incident'), true],
    [item('Post-incident review'), true],
    [item('POSTMORTEM'), true],
    [item('Bug', ['post-mortem']), true],
    [item('Task', ['incident-2026']), true],
    [SAMPLE_INCIDENT, true],
    [SAMPLE_CHANGE, false],
    [item('Problem'), false],
    [item('', []), false],
    [{}, false],
  ]) {
    assert.equal(isIncident(work, null), expected, JSON.stringify(work));
  }
});

test('what counts as an incident: the admin\'s types and labels, in any case; the default words no longer count', () => {
  const markers = parseIncidentMarkers({ types: ['Incident'], labels: 'sev1, outage' }).markers;
  assert.deepEqual(markers, { types: ['Incident'], labels: ['sev1', 'outage'] });
  assert.equal(isIncident(item('incident'), markers), true);
  assert.equal(isIncident(item('Bug', ['SEV1']), markers), true);
  assert.equal(isIncident(item('Bug', ['outage', 'x']), markers), true);
  assert.equal(isIncident(item('Post-incident review'), markers), false, 'not listed: the default words do not count');
  assert.equal(isIncident(item('Bug', ['sev10']), markers), false, 'whole labels, not parts');
  assert.equal(isIncident(SAMPLE_INCIDENT, markers), false, 'the sample incident needs one of its labels listed');
  assert.equal(isIncident(SAMPLE_INCIDENT, parseIncidentMarkers({ labels: ['Incident'] }).markers), true);
});

test('what counts as an incident: the admin\'s input is cleaned and checked', () => {
  assert.deepEqual(parseIncidentMarkers({ types: [' Incident ', 'incident', ''], labels: { value: 'postmortem,,Postmortem , sev1' } }).markers,
    { types: ['Incident'], labels: ['postmortem', 'sev1'] });
  for (const bad of [{}, { types: [], labels: '' }, { types: ['  '], labels: ' , ' }]) {
    assert.match(parseIncidentMarkers(bad).message, /at least one/, JSON.stringify(bad));
  }
  const many = Array.from({ length: MAX_INCIDENT_MARKERS + 1 }, (_, index) => `type-${index}`);
  assert.match(parseIncidentMarkers({ types: many }).message, /At most 20 work item types/);
  assert.match(parseIncidentMarkers({ labels: 'post mortem' }).message, /not a Jira label/);
  assert.match(parseIncidentMarkers({ types: ['x'.repeat(256)] }).message, /at most 255 characters/);
});

test('what counts as an incident: the stored value; anything not valid falls back to the default and says so', () => {
  assert.deepEqual(readIncidentMarkers(undefined), { markers: null, invalid: false });
  assert.deepEqual(readIncidentMarkers({ types: ['Incident'], labels: [] }), { markers: { types: ['Incident'], labels: [] }, invalid: false });
  for (const bad of [UNREADABLE, 'Incident', [], { types: 'Incident', labels: [] }, { types: [], labels: [] }, { types: ['Incident'] },
    { types: ['Incident'], labels: [], extra: 1 }, { types: [1], labels: [] }, { types: ['Incident', 'incident'], labels: [] }, { types: [], labels: ['a b'] }]) {
    assert.deepEqual(readIncidentMarkers(bad), { markers: null, invalid: true }, JSON.stringify(bad));
  }
});

test('what counts as an incident: the rule in words, the audit lines and the answer for AI clients', () => {
  assert.equal(describeIncidentMarkers(null), 'a work item whose type or a label contains incident, postmortem, post-mortem, post-incident (the default)');
  assert.equal(describeIncidentMarkers({ types: ['Incident', 'Post-incident review'], labels: ['postmortem'] }), 'work item types Incident, Post-incident review; labels postmortem');
  const line = (detail) => describeAudit({ action: 'SETTING_CHANGED', actor: 'a', detail: { setting: 'incidentMarkers', ...detail } }).detail;
  assert.equal(line({ types: ['Incident'], labels: ['sev1'] }), 'Incidents: work item types Incident; labels sev1');
  assert.equal(line({ types: [], labels: ['sev1'] }), 'Incidents: labels sev1');
  assert.equal(line({ reset: true }), 'Incidents: back to the default words');
  assert.deepEqual(incidentAnswer(true), { incident: true });
  assert.equal(incidentAnswer(false).incident, false);
  assert.match(incidentAnswer(false).incidentNote, /not marked as an incident on this site/);
});

test('what counts as an incident: who decides, where — never the gate, never a refusal', () => {
  const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
  // readItem no longer classifies; the gate path never reads the setting.
  assert.doesNotMatch(read('jira.js'), /looksLikeIncident|INCIDENT_WORDS|postmortem/);
  for (const path of ['gate.js', 'service.js', 'core/evaluate.js', 'store/items.js']) {
    assert.doesNotMatch(read(path), /incidentMarkers|isIncident/, path);
  }
  // The panel, the Confluence dialog and the incident-text actions use it.
  assert.match(read('resolvers/index.js'), /isIncident\(result\.item, readIncidentMarkers\(await incidentMarkersStored\(\)\)\.markers\)/);
  assert.match(read('resolvers/confluence.js'), /looksLikeIncident: isIncident\(item, readIncidentMarkers\(stored\)\.markers\)/);
  const rovo = read('rovo.js');
  assert.equal(rovo.match(/\.\.\.incidentAnswer\(incidentMarked\)/g).length, 2);
  assert.doesNotMatch(rovo, /if \(!incidentMarked\)/, 'the AI actions answer, they do not refuse');
  // The admin page imports the rule to preview a change: it must stay import-free.
  assert.doesNotMatch(read('core/incident.js'), /^import /m);
});
