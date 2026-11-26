import { useEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { navigate } from 'astro:transitions/client';
import { loadVerses } from '../lib/load';
import { saveQuizResult } from '../lib/progress';
import { emptyAnswer, grade, isAnswered, percent, TYPES, typeInfo, type Answer, type Grade, type Playable } from '../lib/questions';
import QuestionView from './QuestionView';
import Modal, { CloseButton } from './Modal';
import { levelLabel, type Level } from '../lib/age';
import ReportButton from './ReportButton';
import LevelBars from './LevelBars';
import { getSavedSpeakingSpeed, isSpeechSupported, preloadQuestionAudio, setMediaSession, setSpeakingSpeed, speakQuestion, stopSpeaking, pauseSpeaking, resumeSpeaking } from '../lib/speech';
import FloatingAudioButton from './FloatingAudioButton';
import { armSfx, playNext, playSelect, playVerdict, prepareSfx, releaseSfx } from '../lib/sfx';

export interface QuizProps {
  book: string;
  bookName: string;
  questions: Playable[];
  /** The score is kept under this id: "c5" for a chapter test, "alb" for the mock exam, the id of a real exam. */
  scoreId?: string;
  /** false: the answers do not count for the questions known or for the board (the exams). */
  record?: boolean;
  /** false: right answers do not count for the player (the mistakes list). */
  points?: boolean;
  backHref: string;
  onAgain?: () => void;
  /** Other levels of the same chapter offered at the end, with the best score already made there. */
  otherLevels?: LevelOffer[];
  onLevel?: (lv: Level) => void;
}

export interface LevelOffer { id: Level; label: string; who: string; score: string | null; harder: boolean }

/** Every set of questions is played the same way: a chapter test, the mock exam, a real exam, the mistakes. */
export default function Quiz({ book, bookName, questions, scoreId, record = true, points = true, backHref, onAgain, otherLevels, onLevel }: QuizProps) {
  const [i, setI] = useState(0);
  const [answers, setAnswers] = useState<Answer[]>(() => questions.map(emptyAnswer));
  const [grades, setGrades] = useState<(Grade | null)[]>(() => questions.map(() => null));
  const [done, setDone] = useState(false);
  const [leaveTo, setLeaveTo] = useState<(() => void) | null>(null);
  const leaving = useRef(false);
  const barEl = useRef<HTMLDivElement>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [verse, setVerse] = useState(false);
  const [pairIdx, setPairIdx] = useState<number | null>(null);

  // Audio narration state (persistent across questions once activated by user)
  const [autoVoice, setAutoVoice] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [speed, setSpeed] = useState(() => getSavedSpeakingSpeed());
  const speedRef = useRef(speed);
  const autoVoiceRef = useRef(false);
  const isPausedRef = useRef(false);
  const lastSpokenIndex = useRef<number | null>(null);

  speedRef.current = speed;
  autoVoiceRef.current = autoVoice;
  isPausedRef.current = isPaused;

  // Sync saved audio speed from storage on mount
  useEffect(() => {
    const saved = getSavedSpeakingSpeed();
    setSpeed(saved);
    speedRef.current = saved;
  }, []);

  const q = questions[i];
  const g = grades[i];
  const started = answers.some(isAnswered);
  const speechSupported = isSpeechSupported();

  // Once the voice is switched on, buffer the rest of the quiz in background, one question after another,
  // so every next question starts at once (nothing is fetched for players who never use the voice)
  useEffect(() => {
    if (!autoVoice || !questions.length) return;
    let cancelled = false;
    let k = i + 1;
    const preloadNext = () => {
      if (cancelled || k >= questions.length) return;
      preloadQuestionAudio(questions[k++]).finally(preloadNext);
    };
    preloadNext();
    return () => { cancelled = true; };
  }, [autoVoice, questions]);

  // leaving in the middle loses the answers: ask first
  useEffect(() => {
    if (done || !started) return;
    const warn = (e: BeforeUnloadEvent) => { if (!leaving.current) e.preventDefault(); };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [done, started]);

  useEffect(() => { scrollTo({ top: 0 }); }, [i, done]);
  useEffect(() => { setPairIdx(null); }, [q?.id]);

  // the page always leaves room under the answers for the bar at the foot, whatever its height
  useEffect(() => {
    const el = barEl.current;
    if (!el) return;
    const set = () => document.documentElement.style.setProperty('--bar-h', `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => { ro.disconnect(); document.documentElement.style.removeProperty('--bar-h'); };
  }, [done]);

  // a finished test is never played again by going back: this entry of the history now points to the list,
  // and the back arrow goes there too
  useEffect(() => {
    if (!done) return;
    try { history.replaceState(history.state, '', backHref); } catch { /* keep the page as it is */ }
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.('header.top a[data-back]');
      if (!a || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      navigate(backHref);
    };
    addEventListener('click', onClick, true);
    return () => removeEventListener('click', onClick, true);
  }, [done]);

  // slim header while answering
  useEffect(() => {
    if (done) return;
    document.body.classList.add('in-quiz');
    return () => document.body.classList.remove('in-quiz');
  }, [done]);

  // the back arrow (or the logo) leaves the test: ask first
  useEffect(() => {
    if (done) return;
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.('header.top a') as HTMLAnchorElement | null;
      if (!a || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const back = a.matches('a[data-back]');
      setLeaveTo(() => () => {
        leaving.current = true;
        if (back && (history.state?.index ?? 0) > 0) history.back();
        else location.assign(a.href);
      });
    };
    addEventListener('click', onClick, true);
    return () => removeEventListener('click', onClick, true);
  }, [done]);

  const setAnswer = (a: Answer) => setAnswers(answers.map((x, k) => (k === i ? a : x)));

  const handleToggleVoice = () => {
    if (isSpeaking && !isPaused) {
      pauseSpeaking();
      setIsPaused(true);
      return;
    }
    if (isSpeaking && isPaused) {
      const ok = resumeSpeaking();
      setIsPaused(false);
      if (ok) return;
      // If audio session was lost/ended while paused, replay current question immediately
      speakQuestion(q, {
        rate: speedRef.current,
        onStart: () => {
          setIsSpeaking(true);
          setIsPaused(false);
        },
        onEnd: () => {
          setIsSpeaking(false);
          setIsPaused(false);
        },
        onError: () => {
          setIsSpeaking(false);
          setIsPaused(false);
        },
        onPause: () => setIsPaused(true),
      });
      return;
    }
    stopSpeaking();
    setAutoVoice(true);
    autoVoiceRef.current = true;
    setIsSpeaking(true);
    setIsPaused(false);
    lastSpokenIndex.current = i;
    speakQuestion(q, {
      rate: speedRef.current,
      onStart: () => {
        setIsSpeaking(true);
        setIsPaused(false);
      },
      onEnd: () => {
        setIsSpeaking(false);
        setIsPaused(false);
      },
      onError: () => {
        setIsSpeaking(false);
        setIsPaused(false);
      },
      onPause: () => setIsPaused(true),
    });
  };

  // Lock screen and headphones: which question is read, play/pause (through a ref: always the latest state)
  const toggleRef = useRef(handleToggleVoice);
  toggleRef.current = handleToggleVoice;
  useEffect(() => {
    if (!isSpeaking) {
      setMediaSession(null);
      return;
    }
    setMediaSession({
      title: `Întrebarea ${i + 1} din ${questions.length}`,
      album: bookName,
      onPlay: () => { if (isPausedRef.current) toggleRef.current(); },
      onPause: () => { if (!isPausedRef.current) toggleRef.current(); },
    });
  }, [isSpeaking, i]);

  const handleSpeedChange = (newSpeed: number) => {
    setSpeed(newSpeed);
    speedRef.current = newSpeed;
    setSpeakingSpeed(newSpeed);
  };

  // The current question is always ready to be heard; the next ones too once the voice is on
  useEffect(() => {
    if (questions[i]) preloadQuestionAudio(questions[i]);
    if (!autoVoiceRef.current) return;
    if (questions[i + 1]) preloadQuestionAudio(questions[i + 1]);
    if (questions[i + 2]) preloadQuestionAudio(questions[i + 2]);
  }, [i, questions]);

  // When advancing to another question: if autoVoice was activated, automatically read the new question once
  useEffect(() => {
    if (!autoVoiceRef.current || isPausedRef.current || done || grades[i] || verse) {
      return;
    }
    if (lastSpokenIndex.current === i) return;

    lastSpokenIndex.current = i;
    setIsSpeaking(true);
    setIsPaused(false);

    speakQuestion(q, {
      rate: speedRef.current,
      onStart: () => {
        setIsSpeaking(true);
        setIsPaused(false);
      },
      onEnd: () => {
        setIsSpeaking(false);
        setIsPaused(false);
      },
      onError: () => {
        setIsSpeaking(false);
        setIsPaused(false);
      },
      onPause: () => setIsPaused(true),
    });

    return () => {
      stopSpeaking();
    };
  }, [i]);

  useEffect(() => {
    // the game sounds are ready before the first tap
    void prepareSfx();
    return () => {
      stopSpeaking();
      setMediaSession(null);
      releaseSfx();
    };
  }, []);

  // Sounds on three moments only: choosing an answer, Verifică (in check()) and going on (in next()).
  // The first touch wakes the sounds' audio, so it is running when the click arrives.
  useEffect(() => {
    const wake = () => armSfx();
    const onClick = (e: MouseEvent) => {
      const el = (e.target as Element).closest?.('.q-body button') as HTMLButtonElement | null;
      if (el && !el.disabled) playSelect();
    };
    addEventListener('pointerdown', wake, true);
    addEventListener('click', onClick, true);
    return () => {
      removeEventListener('pointerdown', wake, true);
      removeEventListener('click', onClick, true);
    };
  }, []);

  function check() {
    stopSpeaking();
    // paused audio is dropped with the question it belonged to; a pause also means "stop reading the next ones"
    if (isPausedRef.current) {
      setAutoVoice(false);
      autoVoiceRef.current = false;
    }
    setIsSpeaking(false);
    setIsPaused(false);
    const gr = grade(q, answers[i]);
    playVerdict(gr.right);
    setGrades(grades.map((x, k) => (k === i ? gr : x)));
  }

  function next() {
    playNext();
    if (i < questions.length - 1) return setI(i + 1);
    // nothing counts until the whole test is finished
    if (grades.every(Boolean)) {
      const all = grades as Grade[];
      const ans = record ? questions.map((x, k) => ({ id: x.id, t: x.t, right: all[k].right })) : undefined;
      const ex = scoreId
        ? {
            id: scoreId,
            score: percent(
              all.reduce((s, x) => s + x.points, 0),
              all.reduce((s, x) => s + x.max, 0)
            ),
            count: { right: all.filter((x) => x.right).length, n: all.length },
          }
        : undefined;

      saveQuizResult(book, ans, points, ex).catch((e) => {
        console.error('Eroare la salvarea testului:', e);
        setSaveFailed(true);
      });
    }
    setDone(true);
  }

  // Keyboard controls for PC desktop users:
  // - True/False: 'A', 'V', '1' (Adevărat) or 'F', '2' (Fals)
  // - Single/Multi Choice: 'A'/'1', 'B'/'2', 'C'/'3', 'D'/'4', 'E'/'5'
  // - Multi Choice "Niciun răspuns corect": 'N' or '0'
  // - Enter or Space: Verifică (when answering) or Mai departe (when graded)
  // - 'V': opens Versetul when graded
  // - Escape: closes modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 1. Ignore browser shortcuts (Ctrl/Cmd+F, Alt+…), typing in a field (report form)
      // and any sheet opened above the quiz other than ours (the report modal)
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (!verse && !leaveTo && document.querySelector('.sheet-back')) return;
      // a held key never fires a row of actions, and a focused control outside the answers
      // (the audio button, Verifică, Mai departe, the report button) answers Enter and Space on its own
      if ((e.key === 'Enter' || e.key === ' ') && (e.repeat || (target?.closest('button, a') && !target.closest('.q-body')))) return;

      // 2. Modals handling
      if (verse) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setVerse(false);
        }
        return;
      }
      if (leaveTo) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setLeaveTo(null);
        }
        return;
      }
      if (done || !q) return;

      const key = e.key.toLowerCase();

      // 3. Graded state: Enter / Space / ArrowRight moves to next question, V opens verse
      if (g) {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') {
          e.preventDefault();
          next();
        } else if (key === 'v') {
          e.preventDefault();
          setVerse(true);
        }
        return;
      }

      // 4. Not graded: Enter or Space checks answer if answered
      if (e.key === 'Enter' || e.key === ' ') {
        if (isAnswered(answers[i])) {
          e.preventDefault();
          check();
        }
        return;
      }

      // 5. Answer selection shortcuts by question type
      if (q.t === 'tf') {
        if (key === 'a' || key === 'v' || key === '1') {
          e.preventDefault();
          setAnswer({ t: 'tf', v: true });
        } else if (key === 'f' || key === '2') {
          e.preventDefault();
          setAnswer({ t: 'tf', v: false });
        }
      } else if (q.t === 'one') {
        const keyMap: Record<string, number> = {
          a: 0, '1': 0,
          b: 1, '2': 1,
          c: 2, '3': 2,
          d: 3, '4': 3,
          e: 4, '5': 4,
        };
        const idx = keyMap[key];
        if (idx !== undefined && idx < q.opts.length) {
          e.preventDefault();
          setAnswer({ t: 'one', v: idx });
        }
      } else if (q.t === 'multi') {
        const keyMap: Record<string, number> = {
          a: 0, '1': 0,
          b: 1, '2': 1,
          c: 2, '3': 2,
          d: 3, '4': 3,
          e: 4, '5': 4,
        };
        const idx = keyMap[key];
        const cur = answers[i] as Extract<Answer, { t: 'multi' }>;
        if (idx !== undefined && idx < q.opts.length) {
          e.preventDefault();
          const nextV = cur.v.includes(idx) ? cur.v.filter((x) => x !== idx) : [...cur.v, idx];
          setAnswer({ t: 'multi', v: nextV, none: false });
        } else if (key === 'n' || key === '0') {
          e.preventDefault();
          setAnswer({ t: 'multi', v: [], none: !cur.none });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [i, answers, grades, done, verse, leaveTo, q]);

  if (!q) {
    return <p class="card notice muted" role="alert">Nu s-au găsit întrebări.</p>;
  }

  if (done) {
    return <Results bookName={bookName} questions={questions} answers={answers} grades={grades} saveFailed={saveFailed} backHref={backHref} onAgain={onAgain} otherLevels={otherLevels} onLevel={onLevel} />;
  }

  const topEl = document.getElementById('quiz-top');
  // within one chapter the scene is the same for every question; it is said again only when chapters are mixed (mock exam, mistakes)
  const mixed = new Set(questions.map((x) => `${x.book}/${x.ch}`)).size > 1;
  const pairRef = q.t === 'match' && pairIdx !== null ? q.refs?.[pairIdx] : undefined;
  const pairScene = q.t === 'match' && pairIdx !== null ? q.pairScenes?.[pairIdx] : undefined;
  const scene = mixed
    ? (q.t === 'match' && pairIdx !== null
      ? [pairRef && `${bookName} ${pairRef}`, pairScene].filter(Boolean).join(' — ') || undefined
      : q.scene)
    : undefined;

  return (
    <div class={`quiz${g ? ' has-fb' : ''}`}>
      {topEl && createPortal(
        <>
          <div class="bar" role="progressbar" aria-valuemin={0} aria-valuemax={questions.length} aria-valuenow={i + 1} aria-label="Progres">
            <span class="bar-fill" style={{ width: `${((i + (g ? 1 : 0)) / questions.length) * 100}%` }} />
          </div>
          <span class="qt-n">{i + 1}/{questions.length}</span>
        </>, topEl)}

      <QHead
        q={q}
        bookName={bookName}
        scene={scene}
      />

      <div class="q-body" aria-live="polite">
        <QuestionView key={q.id} q={q} answer={answers[i]} onChange={setAnswer} graded={g} onFocusPair={setPairIdx} />
      </div>

      {saveFailed && <p class="notice notice-bad" role="alert">Răspunsurile nu se salvează acum (progresul și clasamentul nu se actualizează). Spune-i administratorului.</p>}

      {speechSupported && (
        <FloatingAudioButton
          isPlaying={isSpeaking}
          isPaused={isPaused}
          speed={speed}
          onToggle={handleToggleVoice}
          onSpeedChange={handleSpeedChange}
          bottomOffset="calc(var(--bar-h, 72px) + 14px)"
          className={g ? 'is-graded-hidden' : ''}
        />
      )}

      <div ref={barEl} class={`actions${g ? ` is-graded ${g.right ? 'is-right' : 'is-wrong'}` : ''}`}>
        {g ? (
          <Verdict g={g} last={i === questions.length - 1} onVerse={() => setVerse(true)} onNext={next} />
        ) : (
          <button class="btn btn-primary btn-block btn-3d" disabled={!isAnswered(answers[i])} onClick={check}>Verifică</button>
        )}
      </div>

      {verse && <VerseSheet q={q} bookName={bookName} onClose={() => setVerse(false)} />}

      {leaveTo && (
        <Modal class="confirm" role="alertdialog" labelledby="leave-t" onClose={() => setLeaveTo(null)}>
          {(close) => (<>
            <h2 id="leave-t">Ieși din test?</h2>
            <p class="muted">Răspunsurile de până acum nu se păstrează.</p>
            <div class="two">
              <button class="btn btn-ghost" onClick={close}>Rămân</button>
              <button class="btn danger" onClick={leaveTo}>Ieși</button>
            </div>
            {onAgain && (
              <button class="btn btn-ghost btn-block" onClick={() => { setLeaveTo(null); stopSpeaking(); onAgain(); }}>Reia testul de la început</button>
            )}
          </>)}
        </Modal>
      )}
    </div>
  );
}

/** Above the question: what to do, the level it is meant for, the report button, and the verse it comes from. */
function QHead({
  q,
  bookName,
  scene,
}: {
  q: Playable;
  bookName: string;
  scene?: string;
}) {
  return (
    <header class="q-head">
      <div class="q-row">
        <span class="q-kind">{typeInfo(q.t).short}</span>
        <span class="q-age" title="Nivelul întrebării">{levelLabel(q.age)}</span>
        <span class="q-spacer" />
        <ReportButton key={q.id} q={q} small />
      </div>
      <p class="q-where"><b>{bookName} {q.ref}</b></p>
      {scene && <p class="q-scene">{scene}</p>}
    </header>
  );
}

const BOOK_ICON = <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4h7a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H2zM22 4h-7a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h8z" /></svg>;

/** The bottom panel once the answer is checked: the verdict, the verse, and the way on. The right answer is never spelled out: it shows in place and in the verse. */
function Verdict({ g, last, onVerse, onNext }: { g: Grade; last: boolean; onVerse: () => void; onNext: () => void }) {
  return (
    <div class="verdict">
      <div class="verdict-row">
        <span class="verdict-ic" aria-hidden="true">{g.right ? <Tick /> : <Cross />}</span>
        <span class="verdict-text">{g.right ? 'Corect!' : g.points > 0 && g.parts ? `Parțial, ${g.parts.filter(Boolean).length} din ${g.parts.length}` : 'Greșit'}</span>
        <button type="button" class="verse-pill" onClick={onVerse}>{BOOK_ICON}Versetul</button>
      </div>
      <button class="btn btn-block verdict-btn btn-3d" onClick={onNext}>{last ? 'Vezi rezultatul' : 'Mai departe'}</button>
    </div>
  );
}

/** The chapter in a bottom sheet, the verses of the question highlighted and brought into view. */
function VerseSheet({ q, bookName, onClose }: { q: Playable; bookName: string; onClose: () => void }) {
  const [verses, setVerses] = useState<string[] | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const cited = new Set(q.cite.map(([label]) => Number(label.split(':')[1])));

  useEffect(() => {
    let live = true;
    if (!q.ch) return;
    loadVerses(q.book, q.ch).then((v) => live && setVerses(v.length ? v : null), () => {});
    return () => { live = false; };
  }, [q.id]);

  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('.is-cited');
    if (el && box.current) box.current.scrollTop = el.offsetTop - 16;
  }, [verses]);

  return (
    <Modal class="verse-sheet" label={`${bookName} ${q.ch || ''}`} onClose={onClose}>
      {(close) => (<>
        <div class="sheet-top">
          <h2>{bookName} {q.ch || ''}</h2>
          <CloseButton onClick={close} />
        </div>
        <div class="vs-text" ref={box}>
          {verses
            ? verses.map((text, k) => <p class={cited.has(k + 1) ? 'is-cited' : ''}><sup>{k + 1}</sup>{text}</p>)
            : q.cite.map(([label, text]) => <p class="is-cited"><sup>{label}</sup>{text}</p>)}
        </div>
      </>)}
    </Modal>
  );
}

function Tick() {
  return <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.2 3L13 4.5" /></svg>;
}

function Cross() {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>;
}

/** The right answer in words, for the list of missed questions. */
function rightAnswer(q: Playable): string {
  switch (q.t) {
    case 'tf': return q.a ? 'Adevărat' : 'Fals';
    case 'one': return q.opts[q.a];
    case 'multi': return q.a.length ? q.a.map((k) => q.opts[k]).join('; ') : 'Niciun răspuns nu era corect.';
    case 'match': return q.pairs.map(([l, r]) => `${l} → ${r}`).join('\n');
  }
}

interface ResultsProps {
  bookName: string;
  questions: Playable[];
  answers: Answer[];
  grades: (Grade | null)[];
  saveFailed: boolean;
  backHref: string;
  onAgain?: () => void;
  otherLevels?: LevelOffer[];
  onLevel?: (lv: Level) => void;
}

function Results({ bookName, questions, answers, grades, saveFailed, backHref, onAgain, otherLevels, onLevel }: ResultsProps) {
  const [verseOf, setVerseOf] = useState<Playable | null>(null);
  const gs = grades.map((g, k) => g ?? grade(questions[k], answers[k]));
  const right = gs.filter((g) => g.right).length;
  const missed = questions.filter((_, k) => !gs[k].right);
  const share = right / questions.length;
  const praise = share >= 0.9 ? 'Excelent!' : share >= 0.75 ? 'Foarte bine!' : share >= 0.5 ? 'Bine, mai e puțin.' : 'Mai ai de exersat.';
  const ring = 2 * Math.PI * 52;
  // right answers per kind of question, in the order of the paper exam
  const kinds = TYPES.map((t) => {
    const idx = questions.map((q, k) => (q.t === t.t ? k : -1)).filter((k) => k >= 0);
    return { ...t, n: idx.length, ok: idx.filter((k) => gs[k].right).length };
  }).filter((x) => x.n > 0);
  const back = backHref.endsWith('/examene') ? 'Examene' : 'Acasă';
  const barEl = useRef<HTMLDivElement>(null);

  // the two ways out stay at the foot of the screen; the page leaves room for them
  useEffect(() => {
    const el = barEl.current;
    if (!el) return;
    const set = () => document.documentElement.style.setProperty('--bar-h', `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => { ro.disconnect(); document.documentElement.style.removeProperty('--bar-h'); };
  }, []);

  return (
    <div class="quiz results">
      <section class="card score">
        <div class="score-ring" role="img" aria-label={`${right} din ${questions.length}`}>
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle cx="60" cy="60" r="52" class="ring-bg" />
            <circle cx="60" cy="60" r="52" class="ring-fill" stroke-dasharray={ring} stroke-dashoffset={ring * (1 - share)} />
          </svg>
          <span class="score-num">{right}<small>/{questions.length}</small></span>
        </div>
        <p class="score-praise">{praise}</p>
        {saveFailed && <p class="notice notice-bad" role="alert">Răspunsurile nu s-au salvat. Spune-i administratorului.</p>}

        {kinds.length > 1 && (
          <ul class="kinds" aria-label="Pe tipuri de întrebări">
            {kinds.map((k) => (
              <li class={k.ok === k.n ? 'is-full' : k.ok === 0 ? 'is-zero' : ''}>
                <span class="kind-name">{k.short}</span>
                <span class="kind-bar" aria-hidden="true"><span style={{ width: `${(k.ok / k.n) * 100}%` }} /></span>
                <span class="kind-n">{k.ok}/{k.n}</span>
              </li>
            ))}
          </ul>
        )}

        {otherLevels && otherLevels.length > 0 && onLevel && (
          <div class="level-offers">
            <p class="lo-head">Încearcă alt nivel</p>
            {otherLevels.map((o) => (
              <button type="button" class="lo-row" onClick={() => onLevel(o.id)}>
                <LevelBars level={o.id} />
                <span class="lo-name"><b>{o.label}</b><small>{o.who}, {o.harder ? 'mai greu' : 'mai ușor'}</small></span>
                <span class={`lo-score ${o.score ? '' : 'is-new'}`}>{o.score ?? 'Nejucat'}</span>
                <span class="lo-go" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6" /></svg></span>
              </button>
            ))}
          </div>
        )}

      </section>

      {missed.length > 0 ? (
        <section class="stack">
          <h2>De recitit</h2>
          {missed.map((q) => (
            <article class="card missed-card">
              <div class="mc-head">
                <span class="missed-ic" aria-hidden="true"><Cross /></span>
                <span class="missed-q">{q.q.replace(/___/g, '…')}<small>{bookName} {q.ref}</small></span>
              </div>
              <p class="fb-answer"><small>Răspuns corect</small>{rightAnswer(q)}</p>
              <button type="button" class="verse-btn" onClick={() => setVerseOf(q)}>
                {BOOK_ICON}
                <span class="vb-main"><b>Vezi versetul</b><small>{bookName} {q.ref}</small></span>
                <svg class="vb-chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
              </button>
            </article>
          ))}
        </section>
      ) : (
        <p class="card all-right"><span class="verdict-ic" aria-hidden="true"><Tick /></span>Toate răspunsurile au fost corecte.</p>
      )}
      {verseOf && <VerseSheet q={verseOf} bookName={bookName} onClose={() => setVerseOf(null)} />}
      <div ref={barEl} class="actions results-bar">
        {onAgain && (
          <button class="btn btn-ghost" onClick={onAgain}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /></svg>
            Reia testul
          </button>
        )}
        <a class="btn btn-primary" href={backHref}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-8 9 8" /><path d="M5 10v10h14V10" /></svg>
          {back}
        </a>
      </div>
    </div>
  );
}
