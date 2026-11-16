// 목표 캘린더: 날짜마다 "무엇을 얼마만큼" 할지 미리 적고, 그날 얼마나 했는지 채운다.
// - 저장 위치: 하루 기록(days)의 plan 칸 → JSON 백업·가져오기에 그대로 함께 들어간다.
// - 요일 기본 계획: settings 'planTemplates' = { "0": [...], …, "6": [...] } (0=일)
//
// 목표 하나 = { id, cat, text, time, target, unit, limit, got }
//   target 없음 → 체크 한 번으로 끝 (got 0/1)
//   target 있음 → 숫자로 채움 (got / target). limit=true면 "넘지 않기" (간식 2개 이하 등)
//   link 있음 → 한 양을 따로 적지 않고 오늘 탭 '숫자' 칸(예: coding_minutes, game_hours)을 그대로 씀 (두 번 입력 안 하게)
//   step 있음 → +/− 한 번에 움직이는 양
import { state, loadRecord, save } from './core.js';
import { walkTarget } from './workout.js';
import { addDays, weekday, formatKo } from './date.js';
import { getAllDays, getSetting, setSetting } from './db.js';

const $ = sel => document.querySelector(sel);
const DAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
export const CATS = ['할 일', '공부', '운동', '식사', '간식', '생활'];
// 분류를 고르면 단위·'넘지 않기' 기본값을 채워 준다 (직접 바꿀 수 있음)
const CAT_DEFAULT = {
  '할 일': { unit: '', limit: false },
  '공부': { unit: '분', limit: false },
  '운동': { unit: '분', limit: false },
  '식사': { unit: '', limit: false },
  '간식': { unit: '개', limit: true },
  '생활': { unit: '', limit: false },
};

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const fmt = n => (Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString());

// ---------- 계산 ----------

// 한 양: 연결된 숫자 칸이 있으면 그 값, 아니면 목표에 적은 값
export function gotOf(g, rec) {
  if (g.link) return Number(rec?.numbers?.[g.link]) || 0;
  return g.got || 0;
}

export function isDone(g, rec) {
  const got = gotOf(g, rec);
  if (g.target == null) return got >= 1;
  return g.limit ? got <= g.target : got >= g.target;
}

// 넘지 않기 목표는 "그날이 끝나야" 지켰는지 알 수 있다 → 오늘·미래는 아직 판정하지 않는다
function judged(g, date) {
  return !(g.limit && date >= state.today);
}

// 그날 계획의 [달성 수, 전체 수]. 넘지 않기 목표는 넘지 않은 동안 달성으로 센다.
export function planScore(plan, rec) {
  const list = plan || [];
  return [list.filter(g => isDone(g, rec)).length, list.length];
}

// 숫자 목표의 +/− 한 번에 움직일 양: 목표가 클수록 크게
function stepOf(g) {
  if (g.step) return g.step;
  const t = g.target || 1;
  if (t <= 10) return 1;
  if (t <= 60) return 5;
  if (t <= 300) return 10;
  if (t <= 3000) return 100;
  return 1000;
}

function sortPlan(plan) {
  // 시각 있는 목표는 하루 순서대로 위에, 시각 없는 목표(하루 동안 채우는 것)는 아래에 분류 순으로
  const ci = c => { const i = CATS.indexOf(c); return i === -1 ? CATS.length : i; };
  return plan.map((g, i) => [g, i])
    .sort(([a, ai], [b, bi]) => (a.time || '99:99').localeCompare(b.time || '99:99') || ci(a.cat) - ci(b.cat) || ai - bi)
    .map(([g]) => g);
}

function goalText(g) {
  if (g.target == null) return g.text;
  if (g.limit && g.target === 0) return `${g.text} 안 하기`;
  return `${g.text} ${fmt(g.target)}${g.unit}${g.limit ? ' 이하' : ''}`;
}

async function getTemplates() {
  return (await getSetting('planTemplates')) || {};
}

const cleanGoal = g => ({
  id: newId(), cat: g.cat, text: g.text, time: g.time || '', target: g.target ?? null, unit: g.unit || '',
  limit: !!g.limit, got: 0, ...(g.link ? { link: g.link } : {}), ...(g.step ? { step: g.step } : {}), ...(g.note ? { note: g.note } : {}),
});
// 템플릿으로 저장할 때 남길 칸 (한 양·id 빼고)
const tplGoal = ({ cat, text, time, target, unit, limit, link, step, note }) =>
  ({ cat, text, time, target, unit, limit, ...(link ? { link } : {}), ...(step ? { step } : {}), ...(note ? { note } : {}) });

// ---------- Claude 추천 기본 계획 (2026-11-16) ----------
// 지금 항목·시간표(items.json)와 겹치지 않게 '얼마만큼'만 정함. 쉬는 요일·걷기 목표는 지금 설정을 따른다.
// 매매 쉬는 기간(2026-11-14~12-31)이라 평일 아침 매매 칸을 읽기 공부로 씀.
export async function recommendedTemplates() {
  const walkMin = (await walkTarget(state.today)) || 20;
  const rest = state.prefs?.restDays || [0, 6];
  const meals = isRest => [
    { cat: '식사', text: '아침', time: isRest ? '09:00' : '07:55', note: '단백질 먼저 (계란·두부·우유·요거트 중 1) + 밥·빵 조금' },
    { cat: '식사', text: '점심', time: '12:30', note: '단백질 반찬 먼저 · 밥 2/3공기 · 배부르면 멈춤' },
    { cat: '식사', text: '저녁', time: '18:30', note: '단백질 + 채소 · 튀김·볶음 줄이기' },
    { cat: '식사', text: '채소·과일', target: 3, unit: '번', note: '끼니마다 한 접시' },
  ];
  const daily = isRest => [
    ...meals(isRest),
    { cat: '간식', text: '간식', target: isRest ? 2 : 1, unit: '번', limit: true, note: '과일·요거트·견과 한 줌 쪽으로' },
    { cat: '간식', text: '야식', target: 0, unit: '번', limit: true, note: '21시 이후 · 물·차는 괜찮음' },
    { cat: '생활', text: '물', target: 6, unit: '컵', note: '1컵 = 250ml · 아침 1컵 포함' },
    { cat: '운동', text: '걷기', time: '13:30', target: walkMin, unit: '분', step: 5, note: '지금 걷기 목표 · 최소 10분도 OK' },
    { cat: '생활', text: '게임', target: isRest ? 4 : 3, unit: '시간', limit: true, link: 'game_hours', step: 0.5 },
  ];
  const out = {};
  for (let wd = 0; wd <= 6; wd++) {
    if (rest.includes(wd)) {
      out[wd] = daily(true);
      if (wd === 0) out[wd].push({ cat: '할 일', text: '주간 점검 탭 채우기', time: '20:00', note: '다음 주 개선 항목 1개' });
    } else {
      out[wd] = [
        { cat: '공부', text: '읽기 공부', time: '09:00', target: 30, unit: '분', step: 10, note: '책·기사·기업 공부 아무거나' },
        { cat: '공부', text: '직접 코딩 (AI 없이)', time: '14:15', target: 30, unit: '분', link: 'coding_minutes', step: 10 },
        ...daily(false),
      ];
    }
  }
  return out;
}

// ---------- 목표 한 줄 (오늘 탭·목표 탭 공통) ----------
// 체크형: 체크박스. 숫자형: − [한 양/목표] +  (가운데 숫자를 누르면 직접 입력)
function goalRow(g, rec, date, onChange, extraBtns) {
  const row = document.createElement('div');
  row.className = 'goal-row' + (isDone(g, rec) && judged(g, date) ? ' done' : '');
  const got = gotOf(g, rec);
  const time = document.createElement('span');
  time.className = 'slot-time goal-time';
  time.textContent = g.time || '';
  const text = document.createElement('span');
  text.className = 'check-text';
  const main = document.createElement('span');
  main.textContent = goalText(g);
  const small = document.createElement('small');
  small.textContent = g.note ? `${g.cat} · ${g.note}` : g.link ? `${g.cat} · 숫자 칸과 같은 값` : g.cat;
  text.append(main, small);
  row.append(time, text);

  if (g.target == null) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'goal-check';
    input.checked = got >= 1;
    input.setAttribute('aria-label', `${g.text} 완료`);
    input.addEventListener('change', () => { g.got = input.checked ? 1 : 0; onChange(); });
    row.appendChild(input);
  } else {
    const box = document.createElement('div');
    box.className = 'goal-num';
    const minus = document.createElement('button');
    minus.type = 'button'; minus.className = 'icon-btn'; minus.textContent = '−';
    minus.setAttribute('aria-label', `${g.text} 줄이기`);
    const val = document.createElement('button');
    val.type = 'button'; val.className = 'goal-val';
    val.textContent = g.limit && g.target === 0 ? `${fmt(got)}${g.unit}` : `${fmt(got)}/${fmt(g.target)}`;
    val.setAttribute('aria-label', `${g.text} 직접 입력`);
    const plus = document.createElement('button');
    plus.type = 'button'; plus.className = 'icon-btn'; plus.textContent = '+';
    plus.setAttribute('aria-label', `${g.text} 늘리기`);
    const set = v => {
      const n = Math.max(0, Math.round(v * 10) / 10);
      if (g.link) rec.numbers[g.link] = n; else g.got = n;
      onChange();
    };
    minus.addEventListener('click', () => set(got - stepOf(g)));
    plus.addEventListener('click', () => set(got + stepOf(g)));
    val.addEventListener('click', () => {
      const s = prompt(`${g.text}: 한 양 (${g.unit || '숫자'})`, fmt(got));
      if (s == null) return;
      const v = parseFloat(s);
      if (Number.isFinite(v)) set(v);
    });
    box.append(minus, val, plus);
    row.appendChild(box);
  }
  if (extraBtns) row.appendChild(extraBtns);
  return row;
}

// ---------- 오늘 탭의 '오늘 목표' 카드 ----------
// record: 오늘 탭이 들고 있는 그날 기록 (같은 객체를 고쳐서 저장)
export async function renderPlanCard(box, countEl, date, record, goEdit, afterChange) {
  box.innerHTML = '';
  const plan = record.plan || [];
  const [done, total] = planScore(plan, record);
  countEl.textContent = total ? `${done}/${total}` : '';

  if (!total) {
    const tpl = (await getTemplates())[weekday(date)] || [];
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = '세운 목표 없음';
    box.appendChild(p);
    const btns = document.createElement('div');
    btns.className = 'editor-btns';
    if (tpl.length && record.plan === undefined) {
      const use = document.createElement('button');
      use.type = 'button'; use.className = 'btn';
      use.textContent = `${DAY_KO[weekday(date)]}요일 기본 ${tpl.length}개 넣기`;
      use.addEventListener('click', async () => {
        record.plan = tpl.map(cleanGoal);
        await save(record);
        renderPlanCard(box, countEl, date, record, goEdit, afterChange);
      });
      btns.appendChild(use);
    }
    const edit = document.createElement('button');
    edit.type = 'button'; edit.className = 'btn';
    edit.textContent = '목표 세우기';
    edit.addEventListener('click', () => goEdit(date));
    btns.appendChild(edit);
    box.appendChild(btns);
    return;
  }

  for (const g of sortPlan(plan)) {
    box.appendChild(goalRow(g, record, date, async () => {
      await save(record);
      renderPlanCard(box, countEl, date, record, goEdit, afterChange);
      if (g.link && afterChange) afterChange();
    }));
  }
  const edit = document.createElement('button');
  edit.type = 'button'; edit.className = 'btn small-btn goal-edit-link';
  edit.textContent = '목표 고치기';
  edit.addEventListener('click', () => goEdit(date));
  box.appendChild(edit);
}

// ---------- 목표 탭 ----------
let viewMonth = null;   // "YYYY-MM"
let selDate = null;     // 고르고 있는 날짜
let selRec = null;      // 그 날짜 기록
let editingId = null;   // 고치는 중인 목표 id (null = 새로 추가)

export function setPlanDate(date) {
  selDate = date;
  viewMonth = date.slice(0, 7);
  editingId = null;
}

function renderCalendar(byDate) {
  const [y, m] = viewMonth.split('-').map(Number);
  $('#plan-month-label').textContent = `${y}년 ${m}월`;
  const first = `${viewMonth}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (weekday(first) + 6) % 7;
  const grid = $('#plan-calendar');
  grid.innerHTML = ['월', '화', '수', '목', '금', '토', '일'].map(d => `<div class="cal-head">${d}</div>`).join('');
  for (let i = 0; i < lead; i++) grid.insertAdjacentHTML('beforeend', '<div></div>');

  for (let d = 1; d <= lastDay; d++) {
    const date = `${viewMonth}-${String(d).padStart(2, '0')}`;
    const plan = byDate.get(date)?.plan || [];
    const [done, total] = planScore(plan, byDate.get(date));
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'cal-cell plan-cell';
    const num = document.createElement('span');
    num.textContent = d;
    cell.appendChild(num);
    if (total) {
      const sub = document.createElement('small');
      // 지난 날·오늘은 달성 수/전체, 앞으로의 날은 세운 개수
      sub.textContent = date <= state.today ? `${done}/${total}` : `${total}개`;
      cell.appendChild(sub);
      if (date <= state.today) {
        const p = done / total;
        cell.classList.add(`lv${p === 0 ? 0 : Math.min(4, Math.floor(p * 4) + 1)}`);
      } else {
        cell.classList.add('planned');
      }
    }
    cell.title = `${date}` + (total ? ` · 목표 ${total}개` : ' · 목표 없음');
    if (date === state.today) cell.classList.add('is-today');
    if (date === selDate) cell.classList.add('selected');
    cell.addEventListener('click', async () => {
      selDate = date;
      editingId = null;
      await renderPlan();
    });
    grid.appendChild(cell);
  }
}

function fillForm(g) {
  $('#goal-cat').value = g?.cat || '할 일';
  $('#goal-text').value = g?.text || '';
  $('#goal-time').value = g?.time || '';
  $('#goal-target').value = g?.target ?? '';
  $('#goal-unit').value = g?.unit ?? CAT_DEFAULT[$('#goal-cat').value].unit;
  $('#goal-limit').checked = g ? !!g.limit : CAT_DEFAULT[$('#goal-cat').value].limit;
  $('#goal-add').textContent = g ? '저장' : '추가';
  $('#goal-cancel').hidden = !g;
}

function renderDay() {
  const date = selDate;
  const plan = selRec.plan || [];
  const [done, total] = planScore(plan, selRec);
  const when = date === state.today ? ' · 오늘' : date < state.today ? ' · 지난 날' : '';
  $('#plan-day-label').textContent = `${formatKo(date)}${when}`;
  $('#plan-day-count').textContent = total ? `${done}/${total}` : '';

  const list = $('#plan-list');
  list.innerHTML = '';
  if (!total) list.innerHTML = '<p class="muted">세운 목표 없음</p>';
  for (const g of sortPlan(plan)) {
    const btns = document.createElement('div');
    btns.className = 'item-btns';
    const edit = document.createElement('button');
    edit.type = 'button'; edit.className = 'icon-btn'; edit.textContent = '수정';
    edit.addEventListener('click', () => {
      editingId = g.id;
      fillForm(g);
      $('#goal-text').focus();
    });
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'icon-btn'; del.textContent = '삭제';
    del.addEventListener('click', async () => {
      if (!confirm(`'${goalText(g)}' 목표를 지울까요?`)) return;
      selRec.plan = plan.filter(x => x.id !== g.id);
      if (editingId === g.id) editingId = null;
      await save(selRec);
      await renderPlan();
    });
    btns.append(edit, del);
    list.appendChild(goalRow(g, selRec, date, async () => { await save(selRec); await renderPlan(); }, btns));
  }

  // 도구: 요일 기본 불러오기·저장, 전날 복사
  const wd = weekday(date);
  $('#plan-tpl-load').textContent = `${DAY_KO[wd]}요일 기본 계획 넣기`;
  $('#plan-tpl-save').textContent = `이 계획을 ${DAY_KO[wd]}요일 기본으로 저장`;
  $('#plan-tpl-save').disabled = !total;
  const editing = plan.find(g => g.id === editingId);
  if (!editing) editingId = null;
  fillForm(editing || null);
}

export async function renderPlan() {
  if (!selDate) setPlanDate(state.today);
  const days = await getAllDays();
  const byDate = new Map(days.map(r => [r.date, r]));
  renderCalendar(byDate);
  selRec = await loadRecord(selDate);
  const tpl = (await getTemplates())[weekday(selDate)] || [];
  $('#plan-tpl-load').disabled = !tpl.length;
  $('#plan-tpl-status').textContent = tpl.length
    ? `${DAY_KO[weekday(selDate)]}요일 기본: ${tpl.map(goalText).join(' · ')}`
    : `${DAY_KO[weekday(selDate)]}요일 기본 계획 없음`;
  renderDay();
}

export function initPlan(onChanged) {
  const shift = n => {
    const [y, m] = viewMonth.split('-').map(Number);
    viewMonth = new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
    // 달을 넘기면 그 달 1일(이번 달이면 오늘)을 고른다
    selDate = viewMonth === state.today.slice(0, 7) ? state.today : `${viewMonth}-01`;
    editingId = null;
    renderPlan();
  };
  $('#plan-month-prev').addEventListener('click', () => shift(-1));
  $('#plan-month-next').addEventListener('click', () => shift(1));
  $('#plan-go-today').addEventListener('click', () => { setPlanDate(state.today); renderPlan(); });

  const sel = $('#goal-cat');
  sel.innerHTML = CATS.map(c => `<option>${c}</option>`).join('');
  sel.addEventListener('change', () => {
    // 새로 적는 중일 때만 분류 기본값을 채운다 (고치는 중엔 사용자가 정한 값 유지)
    if (editingId) return;
    $('#goal-unit').value = CAT_DEFAULT[sel.value].unit;
    $('#goal-limit').checked = CAT_DEFAULT[sel.value].limit;
  });

  const add = async () => {
    const text = $('#goal-text').value.trim();
    if (!text) { $('#goal-text').focus(); return; }
    const t = parseFloat($('#goal-target').value);
    const limitOn = $('#goal-limit').checked;
    // 0은 '넘지 않기'일 때만 의미가 있음 (야식 0번 = 안 하기)
    const target = Number.isFinite(t) && (t > 0 || (t === 0 && limitOn)) ? Math.round(t * 10) / 10 : null;
    const fields = {
      cat: sel.value, text, time: $('#goal-time').value,
      target, unit: target == null ? '' : $('#goal-unit').value.trim(),
      limit: target != null && limitOn,
    };
    selRec.plan = selRec.plan || [];
    const old = selRec.plan.find(g => g.id === editingId);
    if (old) {
      // 체크형↔숫자형이 바뀌면 한 양은 0부터
      const kindChanged = (old.target == null) !== (target == null);
      Object.assign(old, fields, kindChanged ? { got: 0 } : {});
    } else {
      selRec.plan.push({ id: newId(), ...fields, got: 0 });
    }
    editingId = null;
    await save(selRec);
    await renderPlan();
    if (onChanged) await onChanged(selDate);
    $('#goal-text').focus();
  };
  $('#goal-add').addEventListener('click', add);
  $('#goal-text').addEventListener('keydown', e => { if (e.key === 'Enter') add(); });
  $('#goal-cancel').addEventListener('click', () => { editingId = null; fillForm(null); });

  $('#plan-copy-prev').addEventListener('click', async () => {
    const prev = await loadRecord(addDays(selDate, -1));
    if (!prev.plan?.length) { alert('전날 세운 목표가 없어요.'); return; }
    const n = prev.plan.length;
    if (selRec.plan?.length && !confirm(`이미 있는 목표 ${selRec.plan.length}개 뒤에 전날 목표 ${n}개를 붙일까요?`)) return;
    selRec.plan = [...(selRec.plan || []), ...prev.plan.map(cleanGoal)];
    await save(selRec);
    await renderPlan();
  });

  $('#plan-tpl-load').addEventListener('click', async () => {
    const tpl = (await getTemplates())[weekday(selDate)] || [];
    if (!tpl.length) return;
    if (selRec.plan?.length && !confirm(`이미 있는 목표 ${selRec.plan.length}개 뒤에 기본 계획 ${tpl.length}개를 붙일까요?`)) return;
    selRec.plan = [...(selRec.plan || []), ...tpl.map(cleanGoal)];
    await save(selRec);
    await renderPlan();
  });

  $('#plan-tpl-save').addEventListener('click', async () => {
    const plan = selRec.plan || [];
    if (!plan.length) return;
    const wd = weekday(selDate);
    const tpls = await getTemplates();
    if (tpls[wd]?.length && !confirm(`${DAY_KO[wd]}요일 기본 계획(${tpls[wd].length}개)을 이 계획 ${plan.length}개로 바꿀까요?`)) return;
    tpls[wd] = sortPlan(plan).map(tplGoal);
    await setSetting('planTemplates', tpls);
    await renderPlan();
  });

  $('#plan-tpl-recommend').addEventListener('click', async () => {
    const tpls = await getTemplates();
    const had = Object.values(tpls).filter(v => v?.length).length;
    if (had && !confirm(`이미 저장한 요일 기본 계획 ${had}개 요일을 추천 계획으로 바꿀까요? (날짜에 이미 넣은 목표는 그대로)`)) return;
    await setSetting('planTemplates', await recommendedTemplates());
    // 고른 날에 아직 목표가 없으면 바로 넣어 준다
    if (!selRec.plan?.length) {
      selRec.plan = ((await getTemplates())[weekday(selDate)] || []).map(cleanGoal);
      await save(selRec);
    }
    await renderPlan();
    if (onChanged) await onChanged(selDate);
  });

  $('#plan-tpl-clear').addEventListener('click', async () => {
    const wd = weekday(selDate);
    const tpls = await getTemplates();
    if (!tpls[wd]?.length) return;
    if (!confirm(`${DAY_KO[wd]}요일 기본 계획을 지울까요? (이미 날짜에 넣은 목표는 그대로)`)) return;
    delete tpls[wd];
    await setSetting('planTemplates', tpls);
    await renderPlan();
  });
}
