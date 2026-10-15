import { useState, useEffect, useRef, useCallback } from "react";

const SIZE = 4;
const BEST_SCORE_KEY = "rizz-2048-best";
const SLIDE_MS = 140;

type Dir = "left" | "right" | "up" | "down";

interface Tile {
  id: number;
  value: number;
  row: number;
  col: number;
  isNew: boolean;
  isMerged: boolean;
  ghost: boolean; // absorbed tile, kept briefly so it can slide into the merge
}

let nextId = 1;

// ── Sound helpers (Web Audio API) — same pattern as SlotMachine ───
const getAudioCtx = (() => {
  let ctx: AudioContext | null = null;
  return () => {
    if (!ctx) ctx = new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  };
})();

const playBeep = (freq: number, duration: number, vol = 0.15, type: OscillatorType = "square") => {
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.type = type; osc.frequency.value = freq;
    gain.gain.setValueAtTime(vol, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.start(); osc.stop(ctx.currentTime + duration);
  } catch { /* AudioContext blocked — silent fallback */ }
};

const playSlideSound  = () => playBeep(200, 0.05, 0.08, "triangle");
const playMergeSound  = (value: number) => {
  const base = 300 + Math.log2(value) * 40;
  playBeep(base, 0.09, 0.15, "sine");
  setTimeout(() => playBeep(base * 1.35, 0.1, 0.12, "sine"), 70);
};
const playGameOverSnd = () => [330, 262, 196, 147].forEach((f, i) => setTimeout(() => playBeep(f, 0.18, 0.18, "sawtooth"), i * 140));
const playWinSound    = () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => playBeep(f, 0.25, 0.25, "sine"), i * 120));

// Coordinates of one line in move order (index 0 = where tiles stack up)
const lineCoords = (l: number, dir: Dir): [number, number][] =>
  Array.from({ length: SIZE }, (_, k) => {
    if (dir === "left") return [l, k];
    if (dir === "right") return [l, SIZE - 1 - k];
    if (dir === "up") return [k, l];
    return [SIZE - 1 - k, l];
  });

const spawnRandom = (occupied: Tile[]): Tile | null => {
  const taken = new Set(occupied.map(t => `${t.row}-${t.col}`));
  const free: [number, number][] = [];
  for (let r = 0; r < SIZE; r++)
    for (let c = 0; c < SIZE; c++)
      if (!taken.has(`${r}-${c}`)) free.push([r, c]);
  if (free.length === 0) return null;
  const [r, c] = free[Math.floor(Math.random() * free.length)];
  return { id: nextId++, value: Math.random() < 0.9 ? 2 : 4, row: r, col: c, isNew: true, isMerged: false, ghost: false };
};

const initialTiles = (): Tile[] => {
  const first = spawnRandom([])!;
  const second = spawnRandom([first])!;
  return [first, second];
};

const computeMove = (tiles: Tile[], dir: Dir) => {
  const clean = tiles.filter(t => !t.ghost).map(t => ({ ...t, isNew: false, isMerged: false }));
  const grid: (Tile | null)[][] = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
  clean.forEach(t => { grid[t.row][t.col] = t; });

  const survivors: Tile[] = [];
  const ghosts: Tile[] = [];
  let gained = 0;
  let moved = false;
  let maxMerged = 0;

  for (let l = 0; l < SIZE; l++) {
    const coords = lineCoords(l, dir);
    const line = coords.map(([r, c]) => grid[r][c]).filter((t): t is Tile => t !== null);

    let target = 0;
    let i = 0;
    while (i < line.length) {
      const [tr, tc] = coords[target];
      const a = line[i];
      const b = i + 1 < line.length ? line[i + 1] : null;
      if (b && b.value === a.value) {
        a.row = tr; a.col = tc; a.value *= 2; a.isMerged = true;
        b.row = tr; b.col = tc; b.ghost = true;
        gained += a.value;
        maxMerged = Math.max(maxMerged, a.value);
        moved = true;
        survivors.push(a);
        ghosts.push(b);
        i += 2;
      } else {
        if (a.row !== tr || a.col !== tc) moved = true;
        a.row = tr; a.col = tc;
        survivors.push(a);
        i += 1;
      }
      target++;
    }
  }

  if (!moved) return null;

  const spawned = spawnRandom(survivors);
  if (spawned) survivors.push(spawned);

  // Game over when the board is full and no adjacent values match
  const valGrid: number[][] = Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
  survivors.forEach(t => { valGrid[t.row][t.col] = t.value; });
  let stuck = true;
  outer: for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (valGrid[r][c] === 0) { stuck = false; break outer; }
      if (c + 1 < SIZE && valGrid[r][c] === valGrid[r][c + 1]) { stuck = false; break outer; }
      if (r + 1 < SIZE && valGrid[r][c] === valGrid[r + 1][c]) { stuck = false; break outer; }
    }
  }

  return { tiles: [...survivors, ...ghosts], gained, maxMerged, gameOver: stuck };
};

const Game2048 = () => {
  const [tiles, setTiles] = useState<Tile[]>(initialTiles);
  const [score, setScore] = useState(0);
  const [best, setBest] = useState(() => Number(localStorage.getItem(BEST_SCORE_KEY)) || 0);
  const [won, setWon] = useState(false);
  const [keepPlaying, setKeepPlaying] = useState(false);
  const [gameOver, setGameOver] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const ghostTimer = useRef<number | null>(null);
  const mergeTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (ghostTimer.current) window.clearTimeout(ghostTimer.current);
    if (mergeTimer.current) window.clearTimeout(mergeTimer.current);
  }, []);

  const doMove = useCallback((dir: Dir) => {
    if (gameOver || (won && !keepPlaying)) return;
    const result = computeMove(tiles, dir);
    if (!result) return;

    setTiles(result.tiles);

    if (soundOn) {
      playSlideSound();
      if (result.gained > 0) playMergeSound(result.maxMerged);
    }
    if (result.gained > 0) {
      const total = score + result.gained;
      setScore(total);
      if (total > best) {
        setBest(total);
        localStorage.setItem(BEST_SCORE_KEY, String(total));
      }
      if (!won && result.tiles.some(t => !t.ghost && t.value >= 2048)) {
        setWon(true);
        if (soundOn) setTimeout(playWinSound, 200);
      }
    }
    if (result.gameOver) {
      setGameOver(true);
      if (soundOn) { if (mergeTimer.current) window.clearTimeout(mergeTimer.current); mergeTimer.current = window.setTimeout(playGameOverSnd, 220); }
    }

    // Remove ghosts once they have finished sliding into the merged tile
    if (ghostTimer.current) window.clearTimeout(ghostTimer.current);
    ghostTimer.current = window.setTimeout(() => {
      setTiles(cur => cur.filter(t => !t.ghost));
    }, SLIDE_MS + 40);
  }, [tiles, score, best, won, keepPlaying, gameOver, soundOn]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const map: Record<string, Dir> = {
        ArrowLeft: "left", a: "left", A: "left",
        ArrowRight: "right", d: "right", D: "right",
        ArrowUp: "up", w: "up", W: "up",
        ArrowDown: "down", s: "down", S: "down",
      };
      const dir = map[e.key];
      if (dir) { e.preventDefault(); doMove(dir); }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [doMove]);

  const resetGame = () => {
    if (ghostTimer.current) window.clearTimeout(ghostTimer.current);
    setTiles(initialTiles());
    setScore(0);
    setWon(false);
    setKeepPlaying(false);
    setGameOver(false);
  };

  const tileClass = (v: number) => (v >= 2048 ? "t2048" : `t${v}`);

  return (
    <div className="g2048-container">
      <div className="g2048-scores">
        <div className="g2048-score-box">
          <span className="g2048-score-label">SCORE</span>
          <span className="g2048-score-value">{score}</span>
        </div>
        <div className="g2048-score-box">
          <span className="g2048-score-label">BEST</span>
          <span className="g2048-score-value">{best}</span>
        </div>
        <button
          className={`g2048-sound-btn${soundOn ? " on" : ""}`}
          onClick={() => setSoundOn(s => !s)}
          aria-label="Toggle sound"
          title={soundOn ? "Sound ON" : "Sound OFF"}
        >
          {soundOn ? "🔊" : "🔇"}
        </button>
      </div>

      <div className="g2048-board">
        {Array.from({ length: SIZE * SIZE }).map((_, idx) => (
          <div key={idx} className="g2048-cell" />
        ))}

        {tiles.map(t => (
          <div
            key={t.id}
            className={`g2048-tile ${tileClass(t.value)} ${t.isNew ? "new" : ""} ${t.isMerged ? "merged" : ""} ${t.ghost ? "ghost" : ""}`}
            style={{ "--r": t.row, "--c": t.col } as React.CSSProperties}
          >
            {t.value}
          </div>
        ))}

        {gameOver && (
          <div className="g2048-overlay">
            <p className="g2048-overlay-text text-red">💥 Game Over!</p>
            <button className="nb-btn" onClick={resetGame}>Try Again</button>
          </div>
        )}
        {won && !keepPlaying && !gameOver && (
          <div className="g2048-overlay">
            <p className="g2048-overlay-text text-yellow">🎉 You made 2048!</p>
            <div className="g2048-overlay-btns">
              <button className="nb-btn" onClick={() => setKeepPlaying(true)}>Keep Going</button>
              <button className="nb-btn" onClick={resetGame}>New Game</button>
            </div>
          </div>
        )}
      </div>

      {/* On-screen D-pad for mobile */}
      <div className="g2048-controls">
        <div />
        <button className="g2048-ctrl-btn" onClick={() => doMove("up")} aria-label="Move up">▲</button>
        <div />
        <button className="g2048-ctrl-btn" onClick={() => doMove("left")} aria-label="Move left">◀</button>
        <button className="g2048-ctrl-btn" onClick={() => doMove("down")} aria-label="Move down">▼</button>
        <button className="g2048-ctrl-btn" onClick={() => doMove("right")} aria-label="Move right">▶</button>
      </div>

      <button className="nb-btn game-reset-btn" onClick={resetGame} style={{ marginTop: "1rem" }}>
        New Game
      </button>
      <p style={{ marginTop: "0.5rem", fontSize: "0.8rem", color: "var(--color-muted)" }}>
        Use Arrow Keys / WASD or the buttons to merge tiles
      </p>
    </div>
  );
};

export default Game2048;
