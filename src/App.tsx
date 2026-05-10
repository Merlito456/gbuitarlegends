import React, { useState, useEffect, useRef, useCallback } from 'react';
import { 
  Play, RotateCcw, Info, Music, Target, 
  Flame, Trophy, Keyboard, Sparkles, Youtube, 
  Link as LinkIcon, Pause, Settings2, Search,
  Lock, Plus, ChevronLeft, Trash2, LogIn, LogOut, ShieldAlert
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { db, auth, loginWithGoogle, collection, getDocs, setDoc, doc, query, orderBy, serverTimestamp } from './firebase';
import { onAuthStateChanged, User } from 'firebase/auth';

// ---------- FIRESTORE ERROR HANDLING ----------
enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// ---------- CONFIG ----------
const LANES = [
  { name: "GREEN", key: 'd', x: 55, color: "#2ecc71", glow: "#27ae60" },
  { name: "RED", key: 'f', x: 162, color: "#e74c3c", glow: "#c0392b" },
  { name: "YELLOW", key: 'j', x: 268, color: "#f1c40f", glow: "#f39c12" },
  { name: "BLUE", key: 'k', x: 375, color: "#3498db", glow: "#2980b9" }
];

const NOTE_SPEED = 650;        
const HIT_Y_TARGET = 720;       
const HIT_WINDOW_MS = 150;      
const CANVAS_WIDTH = 430;
const CANVAS_HEIGHT = 820;

interface Song {
  id: string;
  title: string;
  artist: string;
  youtubeUrl: string;
  youtubeId: string;
  charts: {
    easy: string;
    normal: string;
    expert: string;
  };
  createdAt?: any;
}

interface Note {
  laneIndex: number;
  timeSec: number;
  durationSec: number;
  hit: boolean;
  missed?: boolean;
  holdStarted?: boolean;
  holdCompleted?: boolean;
}

interface ActiveHold {
  noteIndex: number;
  startTime: number;
  laneIndex: number;
}

declare global {
  interface Window {
    onYouTubeIframeAPIReady: () => void;
    YT: any;
  }
}

export default function App() {
  // Navigation State
  const [currentView, setCurrentView] = useState<"menu" | "game" | "browser" | "admin_auth" | "admin" | "level_select">("menu");
  const [adminPassword, setAdminPassword] = useState("");
  const [isAdminAuthenticated, setIsAdminAuthenticated] = useState(false);
  const [currentUser, setCurrentUser] = useState<User | null>(null);

  // Game/Data State
  const [songs, setSongs] = useState<Song[]>([]);
  const [selectedSong, setSelectedSong] = useState<Song | null>(null);
  const [selectedArtist, setSelectedArtist] = useState<string | null>(null);
  
  // Browser Helpers
  const artists = [...new Set(songs.map(s => s.artist))].sort() as string[];
  const songsByArtist = songs.reduce((acc, song) => {
    if (!acc[song.artist]) acc[song.artist] = [];
    acc[song.artist].push(song);
    return acc;
  }, {} as Record<string, Song[]>);
  
  // UI State
  const [score, setScore] = useState(0);
  const [combo, setCombo] = useState(0);
  const [hitCount, setHitCount] = useState(0);
  const [totalNotes, setTotalNotes] = useState(0);
  const [gameStatus, setGameStatus] = useState<"idle" | "playing" | "complete">("idle");
  const [countdown, setCountdown] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState("⚡ pick a song from the library");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  
  const [difficulty, setDifficulty] = useState<"easy" | "normal" | "expert">("normal");
  const [charts, setCharts] = useState({
    easy: "",
    normal: "",
    expert: ""
  });

  const [isYoutubeReady, setIsYoutubeReady] = useState(false);
  const playerRef = useRef<any>(null);
  
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const notesRef = useRef<Note[]>([]);
  const activeHoldsRef = useRef<Map<number, ActiveHold>>(new Map());
  const activeTouchesRef = useRef<Map<number, number>>(new Map()); // identifier -> laneIndex
  const pressedLanesRef = useRef<Set<number>>(new Set()); // visual feedback
  const engineRef = useRef({
    score: 0,
    combo: 0,
    hitCount: 0,
    currentTime: 0,
    gameActive: false,
    animationId: 0,
    particles: [] as any[]
  });

  const createParticles = (x: number, y: number, color: string) => {
    for (let i = 0; i < 15; i++) {
      engineRef.current.particles.push({
        x,
        y,
        vx: (Math.random() - 0.5) * 12,
        vy: (Math.random() - 0.5) * 12,
        life: 1.0,
        color,
        size: Math.random() * 4 + 2
      });
    }
  };

  // Fetch Songs on Mount
  useEffect(() => {
    const fetchSongs = async () => {
      const path = 'songs';
      try {
        const q = query(collection(db, path), orderBy('createdAt', 'desc'));
        const querySnapshot = await getDocs(q);
        const fetchedSongs = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Song));
        setSongs(fetchedSongs);
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    };
    fetchSongs();

    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user);
    });
    return () => unsubscribe();
  }, []);

  const updateUI = useCallback(() => {
    setScore(engineRef.current.score);
    setCombo(engineRef.current.combo);
    setHitCount(engineRef.current.hitCount);
  }, []);

  const handleSelectSong = useCallback((song: Song) => {
    setSelectedSong(song);
    setYoutubeUrl(song.youtubeUrl || "");
    setCharts(song.charts);
    setDifficulty("normal");
    setCurrentView("level_select");
    setStatusMessage(`🎸 Selected: ${song.title} - ${song.artist}`);
  }, []);

  const handleAdminLogin = async () => {
    try {
      await loginWithGoogle();
    } catch (e) {
      alert("Login failed. Check console.");
    }
  };

  const handleAdminAuth = () => {
    if (adminPassword === "07141994") {
      setIsAdminAuthenticated(true);
      setCurrentView("admin");
    } else {
      alert("Incorrect password");
    }
  };

  const handleSaveSong = async (songData: any) => {
    if (!currentUser) {
      alert("You must be logged in to save songs.");
      return;
    }
    
    const path = 'songs';
    try {
      const id = songData.id || `song_${Date.now()}`;
      let youtubeId = "";
      try {
        const url = new URL(songData.youtubeUrl);
        if (url.hostname.includes('youtube.com')) {
          youtubeId = url.searchParams.get('v') || "";
        } else if (url.hostname.includes('youtu.be')) {
          youtubeId = url.pathname.slice(1) || "";
        }
      } catch (e) {
        youtubeId = songData.youtubeUrl;
      }

      const songToSave = {
        title: songData.title,
        artist: songData.artist,
        youtubeUrl: songData.youtubeUrl,
        youtubeId: youtubeId,
        charts: songData.charts,
        createdAt: songData.createdAt || serverTimestamp(),
      };

      await setDoc(doc(db, path, id), songToSave);
      
      // Refresh list
      const q = query(collection(db, path), orderBy('createdAt', 'desc'));
      const querySnapshot = await getDocs(q);
      const fetchedSongs = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Song));
      setSongs(fetchedSongs);
      
      alert("Song saved successfully!");
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  };

  const handleDeleteSong = async (id: string) => {
    if (!currentUser) return;
    if (!window.confirm("Are you sure you want to delete this song?")) return;

    const path = `songs/${id}`;
    try {
      const { deleteDoc } = await import('firebase/firestore');
      await deleteDoc(doc(db, 'songs', id));
      setSongs(prev => prev.filter(s => s.id !== id));
      alert("Song deleted.");
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  };

  const draw = useCallback((nowSec: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

    // Update & Draw Particles
    engineRef.current.particles = engineRef.current.particles.filter(p => p.life > 0);
    engineRef.current.particles.forEach(p => {
      p.x += p.vx;
      p.y += p.vy;
      p.life -= 0.03;
      ctx.globalAlpha = p.life;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1.0;

    // DRAW BASE TRACK
    LANES.forEach((lane, i) => {
      const isHolding = activeHoldsRef.current.has(i);
      const isPressed = pressedLanesRef.current.has(i);

      // Lane Background Gradient
      const widthPerLane = CANVAS_WIDTH / 4;
      const visualLaneWidth = widthPerLane * 0.85; // Add spacing between lanes
      const laneGradient = ctx.createLinearGradient(lane.x - (visualLaneWidth/2), 0, lane.x + (visualLaneWidth/2), 0);
      laneGradient.addColorStop(0, "rgba(255,255,255,0)");
      laneGradient.addColorStop(0.5, isPressed || isHolding ? `${lane.color}25` : "rgba(255,255,255,0.04)");
      laneGradient.addColorStop(1, "rgba(255,255,255,0)");
      
      ctx.fillStyle = laneGradient;
      ctx.fillRect(lane.x - visualLaneWidth/2, 0, visualLaneWidth, CANVAS_HEIGHT);

      // Lane Separator Lines (Dashed/Subtle)
      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      ctx.setLineDash([10, 20]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(lane.x - widthPerLane/2, 0);
      ctx.lineTo(lane.x - widthPerLane/2, CANVAS_HEIGHT);
      ctx.stroke();
      ctx.setLineDash([]);

      // HIT RECEPTOR
      if (isPressed || isHolding) {
        ctx.shadowBlur = 40;
        ctx.shadowColor = lane.color;
        const pulse = (Math.sin(Date.now() * 0.01) + 1) / 2;
        ctx.fillStyle = `${lane.color}${Math.floor(80 + pulse * 40).toString(16).padStart(2, '0')}`;
      } else {
        ctx.fillStyle = "rgba(255,255,255,0.06)";
        ctx.shadowBlur = 0;
      }

      ctx.beginPath();
      ctx.arc(lane.x, HIT_Y_TARGET, 40, 0, Math.PI * 2);
      ctx.fill();

      // Outer Ring
      ctx.strokeStyle = (isPressed || isHolding) ? lane.color : "rgba(255,255,255,0.15)";
      ctx.lineWidth = (isPressed || isHolding) ? 6 : 2;
      ctx.beginPath();
      ctx.arc(lane.x, HIT_Y_TARGET, 40, 0, Math.PI * 2);
      ctx.stroke();
      
      ctx.shadowBlur = 0;
    });

    // DRAW NOTES
    notesRef.current.forEach(n => {
      const activeHolds = Array.from(activeHoldsRef.current.values());
      const isActiveHold = (activeHolds as ActiveHold[]).some(h => h.noteIndex === notesRef.current.indexOf(n));
      if ((n.hit || n.missed) && !isActiveHold) return;
      
      const lane = LANES[n.laneIndex];
      const yPos = HIT_Y_TARGET - (n.timeSec - nowSec) * NOTE_SPEED;
      const tailLength = n.durationSec * NOTE_SPEED;
      
      // Visibility Cull
      if (yPos < -200 || yPos - tailLength > CANVAS_HEIGHT + 200) return;

      // DRAW SUSTAIN TAIL
      if (n.durationSec > 0) {
        ctx.shadowBlur = isActiveHold ? 40 : 0;
        ctx.shadowColor = lane.color;
        
        const tailGradient = ctx.createLinearGradient(lane.x, yPos - tailLength, lane.x, yPos);
        tailGradient.addColorStop(0, `${lane.color}00`);
        tailGradient.addColorStop(isActiveHold ? 0.4 : 0.8, `${lane.color}${isActiveHold ? 'dd' : '55'}`);
        tailGradient.addColorStop(1, `${lane.color}${isActiveHold ? 'ff' : 'aa'}`);
        
        ctx.fillStyle = tailGradient;

        if (isActiveHold) {
          const currentTailBottom = HIT_Y_TARGET;
          const currentTailTop = Math.max(0, yPos - tailLength);
          const currentTailHeight = Math.max(0, currentTailBottom - currentTailTop);
          if (currentTailHeight > 0) {
            ctx.beginPath();
            ctx.roundRect(lane.x - 28, currentTailTop, 56, currentTailHeight, [isActiveHold ? 0 : 28, isActiveHold ? 0 : 28, 0, 0]);
            ctx.fill();
          }
        } else {
          ctx.beginPath();
          ctx.roundRect(lane.x - 24, yPos - tailLength, 48, tailLength, [24, 24, 0, 0]);
          ctx.fill();
        }
        ctx.shadowBlur = 0;
      }

      // NOTE HEAD
      if (!n.hit && yPos <= HIT_Y_TARGET + 80) {
        ctx.shadowBlur = 40;
        ctx.shadowColor = lane.color;
        
        // Outer layer
        ctx.fillStyle = n.durationSec > 0 ? "white" : lane.color;
        ctx.beginPath();
        ctx.arc(lane.x, yPos, n.durationSec > 0 ? 40 : 38, 0, Math.PI * 2);
        ctx.fill();

        // Inner detail
        ctx.shadowBlur = 0;
        ctx.fillStyle = n.durationSec > 0 ? lane.color : "white";
        ctx.beginPath();
        ctx.arc(lane.x, yPos, n.durationSec > 0 ? 18 : 16, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }, []);

  const animate = useCallback(() => {
    const engine = engineRef.current;
    if (engine.gameActive && playerRef.current && typeof playerRef.current.getCurrentTime === 'function') {
      const elapsed = playerRef.current.getCurrentTime();
      engine.currentTime = elapsed;

      activeHoldsRef.current.forEach((hold, laneIndex) => {
        const note = notesRef.current[hold.noteIndex];
        const holdElapsed = elapsed - hold.startTime;
        
        if (holdElapsed >= note.durationSec) {
          note.holdCompleted = true;
          note.hit = true;
          engine.score += 100 * (1 + Math.floor(engine.combo / 10));
          engine.combo++;
          engine.hitCount++;
          activeHoldsRef.current.delete(laneIndex);
          updateUI();
          setStatusMessage("🎸 PERFECT HOLD! +100");
        }
      });

      let anyMiss = false;
      notesRef.current.forEach(n => {
        if (!n.hit && !n.missed && !n.holdStarted && (n.timeSec + (HIT_WINDOW_MS / 1000)) < elapsed) {
          n.missed = true;
          engine.combo = 0;
          anyMiss = true;
        }
      });

      if (anyMiss) {
        updateUI();
        setStatusMessage("💔 MISS! combo broken");
      }

      const allDone = notesRef.current.every(n => n.hit || n.missed);
      if (allDone && notesRef.current.length > 0) {
        engine.gameActive = false;
        setGameStatus("complete");
        setStatusMessage("🏆 SOLO COMPLETE! Beautiful vibrato!");
        playerRef.current.pauseVideo();
      }

      draw(elapsed);
    } else {
      draw(engine.currentTime);
    }
    engine.animationId = requestAnimationFrame(animate);
  }, [draw, updateUI]);

  useEffect(() => {
    if (!window.YT) {
      const tag = document.createElement('script');
      tag.src = "https://www.youtube.com/iframe_api";
      const firstScriptTag = document.getElementsByTagName('script')[0];
      if (firstScriptTag && firstScriptTag.parentNode) {
        firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);
      }
      
      window.onYouTubeIframeAPIReady = () => {
        setIsYoutubeReady(true);
      };
    } else {
      setIsYoutubeReady(true);
    }

    engineRef.current.animationId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(engineRef.current.animationId);
  }, [animate]);

  const loadChart = useCallback(() => {
    const activeChart = charts[difficulty];
    const lines = activeChart.split('\n');
    const newNotes: Note[] = [];
    
    lines.forEach(line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      
      const parts = trimmed.split(/\s+/);
      const time = parseFloat(parts[0]);
      if (isNaN(time)) return;
      
      const colorsStr = parts[1] || "";
      const duration = parts[2] ? parseFloat(parts[2]) : 0;
      const validDuration = isNaN(duration) ? 0 : duration;

      // Support chords: "GREEN-RED-YELLOW"
      const colors = colorsStr.toUpperCase().split('-');
      
      colors.forEach(colorName => {
        const laneIndex = LANES.findIndex(l => l.name === colorName.trim());
        if (laneIndex !== -1) {
          newNotes.push({
            laneIndex,
            timeSec: time,
            durationSec: validDuration,
            hit: false
          });
        }
      });
    });

    if (newNotes.length === 0) {
      setStatusMessage("⚠️ No valid notes! Use format: 1.0 GREEN-RED [duration]");
      return;
    }

    newNotes.sort((a, b) => a.timeSec - b.timeSec);
    
    // Ensure "Allowance/Padding": First note should be at least at 3 seconds
    const firstNoteTime = newNotes[0]?.timeSec || 0;
    const MIN_PADDING = 3.0;
    if (firstNoteTime < MIN_PADDING) {
      const shift = MIN_PADDING - firstNoteTime;
      newNotes.forEach(n => n.timeSec += shift);
    }

    notesRef.current = newNotes;
    setTotalNotes(newNotes.length);
    
    engineRef.current.score = 0;
    engineRef.current.combo = 0;
    engineRef.current.hitCount = 0;
    engineRef.current.currentTime = -5; // Start engine clock at -5 for visual countdown
    engineRef.current.gameActive = false;
    activeHoldsRef.current.clear();
    
    setGameStatus("idle");
    setCountdown(null);
    setStatusMessage(`✅ Stage synchronized: ${difficulty.toUpperCase()}. Ready for start!`);
    updateUI();
  }, [difficulty, charts, updateUI]);

  const syncAndPlay = useCallback(() => {
    if (!playerRef.current) return;
    if (notesRef.current.length === 0) {
      setStatusMessage("❌ No protocol selected. Return to base.");
      return;
    }

    const startPrepTime = performance.now();
    const duration = 5000; // 5 seconds
    
    setCountdown(5);
    setStatusMessage("⚠️ INITIALIZING SYNC...");

    const prepInterval = setInterval(() => {
      const elapsed = performance.now() - startPrepTime;
      const remaining = Math.max(0, 5000 - elapsed);
      const countdownVal = Math.ceil(remaining / 1000);
      
      engineRef.current.currentTime = (elapsed / 1000) - 5;
      
      setCountdown(prev => {
        if (prev !== countdownVal) return countdownVal;
        return prev;
      });

      if (elapsed >= duration) {
        clearInterval(prepInterval);
        setCountdown(null);
        if (playerRef.current && typeof playerRef.current.playVideo === 'function') {
          playerRef.current.playVideo();
          engineRef.current.gameActive = true;
          setGameStatus("playing");
          setStatusMessage("🎵 SYNCED & PLAYING!");
        }
      }
    }, 16);
  }, []);

  const pauseGame = useCallback(() => {
    if (playerRef.current) {
      playerRef.current.pauseVideo();
    }
    engineRef.current.gameActive = false;
    setGameStatus("idle");
    setStatusMessage("⏸️ PAUSED");
  }, []);

  const attemptHit = useCallback((laneIdx: number) => {
    const engine = engineRef.current;
    if (!engine.gameActive) return;

    pressedLanesRef.current.add(laneIdx);
    const nowTime = engine.currentTime;
    let bestNote: Note | null = null;
    let bestNoteIdx = -1;
    let bestDelta = Infinity;

    for (let i = 0; i < notesRef.current.length; i++) {
      const n = notesRef.current[i];
      if (n.hit || n.missed || n.holdStarted) continue;
      if (n.laneIndex !== laneIdx) continue;

      const delta = Math.abs(nowTime - n.timeSec) * 1000;
      if (delta <= HIT_WINDOW_MS) {
        if (delta < bestDelta) {
          bestDelta = delta;
          bestNote = n;
          bestNoteIdx = i;
        }
      } else if (nowTime < n.timeSec - (HIT_WINDOW_MS / 1000)) {
        break;
      }
    }

    if (bestNote) {
      const lane = LANES[laneIdx];
      createParticles(lane.x, HIT_Y_TARGET, lane.color);
      
      if (bestNote.durationSec > 0) {
        bestNote.holdStarted = true;
        activeHoldsRef.current.set(laneIdx, {
          noteIndex: bestNoteIdx,
          startTime: nowTime,
          laneIndex: laneIdx
        });
        engine.score += 50; 
        setStatusMessage(`🎸 HOLD START! Keep ${LANES[laneIdx].name}...`);
      } else {
        bestNote.hit = true;
        engine.hitCount++;
        let points = 100;
        if (bestDelta > 80) points = 50;
        else if (bestDelta > 40) points = 75;
        
        engine.score += points * (1 + Math.floor(engine.combo / 10));
        engine.combo++;
        setStatusMessage(`🎸 HIT! +${points}`);
      }
      updateUI();
    } else if (!activeHoldsRef.current.has(laneIdx)) {
      engine.combo = 0;
      setStatusMessage("❌ MISS!");
      updateUI();
    }
  }, [updateUI]);

  const releaseKey = useCallback((laneIdx: number) => {
    const engine = engineRef.current;
    pressedLanesRef.current.delete(laneIdx);
    
    const hold = activeHoldsRef.current.get(laneIdx);
    if (hold) {
      const note = notesRef.current[hold.noteIndex];
      const nowTime = engine.currentTime;
      const heldDur = nowTime - hold.startTime;
      const percent = Math.min(1, heldDur / note.durationSec);
      
      if (percent > 0.7) {
        note.hit = true;
        engine.hitCount++;
        const points = Math.floor(75 * percent);
        engine.score += points;
        setStatusMessage(`🎸 EARLY RELEASE! ${Math.floor(percent * 100)}% +${points}`);
      } else {
        note.missed = true;
        engine.combo = 0;
        setStatusMessage("💔 HOLD DROPPED!");
      }
      
      activeHoldsRef.current.delete(laneIdx);
      updateUI();
    }
  }, [updateUI]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const getLaneFromX = (clientX: number) => {
      const rect = canvas.getBoundingClientRect();
      const x = (clientX - rect.left) * (CANVAS_WIDTH / rect.width);
      return LANES.findIndex(lane => Math.abs(x - lane.x) < 50);
    };

    const handleTouchStart = (e: TouchEvent) => {
      e.preventDefault();
      Array.from(e.changedTouches).forEach(touch => {
        const laneIdx = getLaneFromX(touch.clientX);
        if (laneIdx !== -1) {
          activeTouchesRef.current.set(touch.identifier, laneIdx);
          attemptHit(laneIdx);
        }
      });
    };

    const handleTouchEnd = (e: TouchEvent) => {
      e.preventDefault();
      Array.from(e.changedTouches).forEach(touch => {
        const laneIdx = activeTouchesRef.current.get(touch.identifier);
        if (laneIdx !== undefined) {
          releaseKey(laneIdx);
          activeTouchesRef.current.delete(touch.identifier);
        }
      });
    };

    canvas.addEventListener('touchstart', handleTouchStart, { passive: false });
    canvas.addEventListener('touchend', handleTouchEnd, { passive: false });
    canvas.addEventListener('touchcancel', handleTouchEnd, { passive: false });

    return () => {
      canvas.removeEventListener('touchstart', handleTouchStart);
      canvas.removeEventListener('touchend', handleTouchEnd);
      canvas.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [attemptHit, releaseKey]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const laneIndex = LANES.findIndex(l => l.key === key);
      if (laneIndex !== -1 && !e.repeat) {
        e.preventDefault();
        attemptHit(laneIndex);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const laneIndex = LANES.findIndex(l => l.key === key);
      if (laneIndex !== -1) {
        e.preventDefault();
        releaseKey(laneIndex);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [attemptHit, releaseKey]);

  useEffect(() => {
    if (isYoutubeReady) {
      let videoId = "dQw4w9WgXcQ";
      try {
        const url = new URL(youtubeUrl);
        if (url.hostname.includes('youtube.com')) {
          videoId = url.searchParams.get('v') || videoId;
        } else if (url.hostname.includes('youtu.be')) {
          videoId = url.pathname.slice(1) || videoId;
        }
      } catch (e) {
        videoId = youtubeUrl || videoId;
      }

      if (playerRef.current) playerRef.current.destroy();

      playerRef.current = new window.YT.Player('youtube-player', {
        height: '100%',
        width: '100%',
        videoId: videoId,
        playerVars: {
          autoplay: 0,
          controls: 1,
          modestbranding: 1,
          rel: 0
        },
        events: {
          onReady: () => setStatusMessage("✅ Video ready. Press SYNC to play!"),
          onStateChange: (event: any) => {
            if (event.data === window.YT.PlayerState.PAUSED) {
              engineRef.current.gameActive = false;
              setGameStatus("idle");
              setStatusMessage("⏸️ PAUSED");
            }
          }
        }
      });
    }

    return () => {
    };
  }, [isYoutubeReady, youtubeUrl]);

  useEffect(() => {
    if (currentView === "game") {
      loadChart();
    }
  }, [currentView, loadChart]);

  const [browserSearch, setBrowserSearch] = useState("");

  const filteredLibrary = songs.filter(s => 
    s.title.toLowerCase().includes(browserSearch.toLowerCase()) || 
    s.artist.toLowerCase().includes(browserSearch.toLowerCase())
  );

  const accValue = totalNotes === 0 ? 100 : (hitCount / totalNotes) * 100;
  const accuracy = accValue.toFixed(1);

  const getGrade = () => {
    if (accValue >= 98) return { label: "S", color: "text-blue-400" };
    if (accValue >= 90) return { label: "A", color: "text-green-400" };
    if (accValue >= 80) return { label: "B", color: "text-yellow-400" };
    return { label: "C", color: "text-red-400" };
  };

  return (
    <div className="h-screen h-[100dvh] bg-black flex justify-center items-center overflow-hidden">
      <div className="w-full max-w-[430px] h-full bg-[#050505] relative shadow-[0_0_100px_rgba(0,0,0,1)] overflow-hidden flex flex-col">
        <ImmersiveBackground />
        
        {currentView === "browser" && (
          <motion.div 
            key="browser"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            className="relative z-10 p-6 flex flex-col flex-1 overflow-y-auto"
          >
            <header className="flex justify-between items-end mb-10 pt-4">
              <div className="flex-1 overflow-hidden">
                 <h1 className="text-5xl font-black italic tracking-tighter uppercase leading-none font-rock truncate">
                   {selectedArtist ? "SETLIST" : "ARTISTS"}
                 </h1>
                 <p className="text-[10px] font-black text-orange-500 uppercase tracking-[0.4em] mt-2 ml-1 truncate">
                   {selectedArtist ? `Artist: ${selectedArtist}` : "World_Tour_Lineup"}
                 </p>
              </div>
              <button 
                onClick={() => {
                  if (selectedArtist) setSelectedArtist(null);
                  else setCurrentView("menu");
                }}
                className="w-12 h-12 bg-white/5 rounded-xl flex items-center justify-center border border-white/10 hover:bg-white/10 transition-colors ml-4 shrink-0"
              >
                {selectedArtist ? <ChevronLeft className="w-6 h-6" /> : <Plus className="w-6 h-6 rotate-45" />}
              </button>
            </header>

            <div className="relative mb-10">
              <Search className="absolute left-6 top-1/2 -translate-y-1/2 w-4 h-4 text-white/20" />
              <input 
                type="text" 
                placeholder={selectedArtist ? "FIND_TRACK..." : "SEARCH_ARTISTS..."} 
                className="w-full bg-white/5 border border-white/10 rounded-2xl py-6 pl-14 pr-6 text-xs font-black uppercase tracking-widest outline-none focus:border-orange-500/50 transition-all placeholder:text-white/10 font-rock"
                value={browserSearch}
                onChange={(e) => setBrowserSearch(e.target.value)}
              />
            </div>

            <div className="space-y-6 pb-24">
              {!selectedArtist ? (
                // ARTIST DIRECTORY
                artists
                  .filter(a => a.toLowerCase().includes(browserSearch.toLowerCase()))
                  .map((artist, idx) => (
                    <motion.div 
                      key={artist}
                      initial={{ opacity: 0, x: -20 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: idx * 0.05 }}
                      whileTap={{ scale: 0.97, rotate: -0.5 }}
                      onClick={() => {
                        setSelectedArtist(artist);
                        setBrowserSearch(""); // Clear search when descending
                      }}
                      className="group relative cursor-pointer"
                    >
                      <div className="bg-gradient-to-br from-white/10 to-white/0 border-l-4 border-orange-600 p-8 rounded-r-2xl transition-all group-hover:bg-white/[0.08] backdrop-blur-md flex items-center justify-between overflow-hidden">
                        <div className="absolute inset-0 bg-[url('https://www.transparenttextures.com/patterns/brushed-alum.png')] opacity-[0.03]" />
                        <div className="relative z-10">
                          <h3 className="font-rock text-2xl text-white italic tracking-tight uppercase group-hover:text-orange-400 transition-colors">
                            {artist}
                          </h3>
                          <p className="text-white/30 text-[10px] font-black uppercase tracking-[0.3em] font-marker mt-1">
                            {songsByArtist[artist]?.length || 0} TRACKS AVAILABLE
                          </p>
                        </div>
                        <div className="w-10 h-10 rounded-lg border border-white/5 bg-black/20 flex items-center justify-center text-white/20 group-hover:text-orange-500 group-hover:border-orange-500/30 transition-all">
                          <ChevronLeft className="w-6 h-6 rotate-180" />
                        </div>
                      </div>
                    </motion.div>
                  ))
              ) : (
                // SONG LIST FOR SELECTED ARTIST
                songsByArtist[selectedArtist]
                  ?.filter(s => s.title.toLowerCase().includes(browserSearch.toLowerCase()))
                  .map((song, idx) => (
                    <motion.div 
                      key={song.id}
                      initial={{ opacity: 0, x: -20 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: idx * 0.05 }}
                      whileTap={{ scale: 0.97, rotate: -0.5 }}
                      onClick={() => handleSelectSong(song)}
                      className="group relative cursor-pointer"
                    >
                      <div className="bg-gradient-to-br from-white/10 to-white/0 border-l-4 border-orange-600 p-6 rounded-r-2xl transition-all group-hover:bg-white/[0.08] backdrop-blur-md flex items-center gap-6 overflow-hidden">
                        <div className="absolute inset-0 bg-[url('https://www.transparenttextures.com/patterns/brushed-alum.png')] opacity-[0.03] group-hover:opacity-[0.05]" />
                        
                        <div className="w-16 h-16 bg-black/40 rounded-xl flex items-center justify-center text-orange-500 shrink-0 border border-white/5 shadow-inner">
                          <Music className="w-8 h-8 group-hover:scale-110 transition-transform" />
                        </div>
                        
                        <div className="flex-1 overflow-hidden relative z-10">
                          <h3 className="font-rock text-xl text-white truncate mb-2 italic tracking-tight uppercase group-hover:text-orange-400 transition-colors">
                            {song.title}
                          </h3>
                          <p className="text-white/40 text-[9px] font-black uppercase tracking-[0.3em] truncate font-marker">
                            {song.artist}
                          </p>
                        </div>
                        
                        <div className="w-12 h-12 rounded-xl border border-white/10 flex items-center justify-center bg-black/20 group-hover:bg-orange-600 group-hover:border-orange-500 transition-all shadow-xl">
                          <Play className="w-5 h-5 fill-current translate-x-0.5 group-hover:text-white text-orange-500" />
                        </div>
                      </div>
                    </motion.div>
                  ))
              )}
            </div>
          </motion.div>
        )}

        {currentView === "level_select" && (
          <LevelSelectView 
            selectedSong={selectedSong}
            difficulty={difficulty}
            onDifficultyChange={setDifficulty}
            onStart={() => setCurrentView("game")}
            onBack={() => setCurrentView("browser")}
          />
        )}

        {currentView === "game" && (
          <GameStage 
            selectedSong={selectedSong}
            canvasRef={canvasRef}
            score={score}
            combo={combo}
            accuracy={accuracy}
            statusMessage={statusMessage}
            youtubeUrl={youtubeUrl}
            onYoutubeUrlChange={setYoutubeUrl}
            syncAndPlay={syncAndPlay}
            pauseGame={pauseGame}
            charts={charts}
            onChartsChange={setCharts}
            difficulty={difficulty}
            onDifficultyChange={setDifficulty}
            onReload={loadChart}
            countdown={countdown}
            onLanePress={attemptHit}
            onLaneRelease={releaseKey}
            onReset={() => {
              notesRef.current.forEach(n => { n.hit = false; n.missed = false; n.holdStarted = false; n.holdCompleted = false; });
              engineRef.current.score = 0;
              engineRef.current.combo = 0;
              engineRef.current.hitCount = 0;
              engineRef.current.currentTime = 0;
              engineRef.current.particles = [];
              activeHoldsRef.current.clear();
              if (playerRef.current) playerRef.current.seekTo(0);
              setGameStatus("idle");
              setCountdown(null);
              updateUI();
            }}
            onExit={() => {
              pauseGame();
              setCountdown(null);
              setCurrentView("browser");
            }}
            gameStatus={gameStatus}
          />
        )}

        {currentView === "menu" && (
          <MainMenuView 
            onPlay={() => setCurrentView("browser")}
            onAdmin={() => setCurrentView("admin_auth")}
          />
        )}

        {currentView === "admin_auth" && (
          <AdminAuthView 
            password={adminPassword}
            onPasswordChange={setAdminPassword}
            onSubmit={handleAdminAuth}
            onBack={() => setCurrentView("menu")}
          />
        )}

        {currentView === "admin" && (
          <div className="flex-1 overflow-y-auto">
            <AdminPanel 
              songs={songs}
              onSave={handleSaveSong}
              onDelete={handleDeleteSong}
              onBack={() => setCurrentView("menu")}
              currentUser={currentUser}
              onLogin={handleAdminLogin}
            />
          </div>
        )}

        <AnimatePresence>
          {gameStatus === "complete" && (
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[200] flex items-center justify-center p-6 bg-black/95 backdrop-blur-3xl"
            >
              <div className="max-w-[340px] w-full bg-[#0a0a0a] border border-white/10 p-10 rounded-[3rem] text-center shadow-2xl relative overflow-hidden">
                <div className="absolute top-0 inset-x-0 h-1 bg-blue-600" />
                
                <motion.div 
                  animate={{ scale: [1, 1.2, 1] }} 
                  transition={{ duration: 0.5 }}
                  className="text-8xl font-black italic tracking-tighter mb-4 text-blue-400 drop-shadow-2xl"
                >
                  {accuracy === "100.0" ? "S" : parseFloat(accuracy) > 90 ? "A" : "B"}
                </motion.div>
                <div className="text-[10px] font-black text-white/30 uppercase tracking-[0.8em] mb-10">Performance Grade</div>

                <div className="space-y-4 mb-10">
                   <div className="bg-white/5 p-6 rounded-3xl border border-white/10">
                     <div className="text-[10px] font-black uppercase text-white/20 mb-2 tracking-widest">FINAL SCORE</div>
                     <div className="text-2xl font-black text-blue-400 font-mono italic">{score.toLocaleString()}</div>
                   </div>
                   <div className="bg-white/5 p-6 rounded-3xl border border-white/10">
                     <div className="text-[10px] font-black uppercase text-white/20 mb-2 tracking-widest">ACCURACY</div>
                     <div className="text-2xl font-black text-white font-mono italic">{accuracy}%</div>
                   </div>
                </div>

                <button 
                  onClick={() => {
                    setGameStatus("idle");
                    setCurrentView("browser");
                  }}
                  className="w-full bg-blue-600 hover:bg-blue-500 text-white py-6 rounded-3xl font-black text-sm tracking-[0.4em] transition-all active:scale-95 shadow-xl uppercase italic"
                >
                  ACKNOWLEDGE
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="hidden">
           <div id="youtube-player" />
        </div>
      </div>
    </div>
  );
}

function ImmersiveBackground() {
  return (
    <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden">
      <div className="absolute inset-0 bg-[#050505]" />
      
      {/* Dynamic Stage Lights */}
      <motion.div 
        animate={{ 
          opacity: [0.1, 0.2, 0.1],
          scale: [1, 1.1, 1],
          rotate: [0, 5, 0]
        }}
        transition={{ duration: 8, repeat: Infinity, ease: "easeInOut" }}
        className="absolute top-[-20%] left-[-10%] w-[80%] h-[80%] bg-orange-600/10 rounded-full blur-[120px]" 
      />
      <motion.div 
        animate={{ 
          opacity: [0.1, 0.2, 0.1],
          scale: [1, 1.1, 1],
          rotate: [0, -5, 0]
        }}
        transition={{ duration: 10, repeat: Infinity, ease: "easeInOut", delay: -2 }}
        className="absolute bottom-[-20%] right-[-10%] w-[80%] h-[80%] bg-red-600/10 rounded-full blur-[120px]" 
      />
      
      {/* Vertical Grunge Lines */}
      <div className="absolute inset-0 opacity-[0.03] pointer-events-none">
        <div className="h-full w-full bg-[linear-gradient(90deg,transparent_95%,rgba(255,255,255,0.2)_95.1%)] bg-[length:40px_100%]" />
      </div>

      <div className="absolute inset-0 bg-[url('https://www.transparenttextures.com/patterns/carbon-fibre.png')] opacity-[0.05] mix-blend-overlay" />
    </div>
  );
}

function MainMenuView({ onPlay, onAdmin }: { onPlay: () => void, onAdmin: () => void }) {
  return (
    <motion.div 
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="relative z-10 flex-1 flex flex-col items-center justify-between p-8 pt-24 pb-16"
    >
      <div className="flex-1 w-full flex flex-col items-center justify-between py-8">
        <motion.div 
          initial={{ y: 30, opacity: 0, scale: 0.8, rotate: -5 }}
          animate={{ y: 0, opacity: 1, scale: 1, rotate: 0 }}
          transition={{ type: "spring", stiffness: 200, damping: 15 }}
          className="text-center relative"
        >
          {/* Logo Glow */}
          <div className="absolute -inset-10 bg-orange-600/20 blur-3xl rounded-full -z-10 mix-blend-screen" />
          
          <div className="relative mb-4 group">
            <Flame className="w-16 h-16 text-orange-500 mx-auto mb-2 drop-shadow-[0_0_15px_rgba(249,115,22,0.6)] group-hover:scale-110 transition-transform" />
            <h1 className="text-7xl font-black italic tracking-tighter text-white leading-none font-rock uppercase drop-shadow-[0_5px_15px_rgba(0,0,0,0.5)]">
              GUITAR<br/>
              <span className="text-orange-500 rock-shimmer text-8xl -ml-2">LEGEND</span>
            </h1>
          </div>
          
          <div className="inline-block bg-white/10 px-4 py-1 skew-x-[-15deg] border-l-4 border-orange-500 backdrop-blur-sm">
             <p className="text-[10px] text-white font-black uppercase tracking-[0.5em] leading-none skew-x-[15deg]">World_Tour_Edition</p>
          </div>
        </motion.div>

        <div className="flex flex-col gap-4 w-full max-w-[320px]">
          <motion.button 
            whileHover={{ scale: 1.05, rotate: -1 }}
            whileTap={{ scale: 0.95 }}
            onClick={onPlay}
            className="w-full py-7 rounded-xl bg-orange-600 text-white font-rock text-xl tracking-wider shadow-[0_10px_40px_rgba(234,88,12,0.4)] transition-all flex items-center justify-center gap-4 group relative overflow-hidden active:bg-orange-500"
          >
            <div className="absolute inset-0 bg-gradient-to-r from-white/0 via-white/10 to-white/0 -translate-x-full group-hover:animate-[shimmer_2s_infinite]" />
            <Play className="w-6 h-6 fill-current" /> SELECT SONG
          </motion.button>
          
          <motion.button 
            whileHover={{ scale: 1.02 }}
            onClick={onAdmin}
            className="w-full py-5 rounded-xl bg-white/5 border border-white/10 text-white/40 font-rock text-[12px] tracking-widest hover:bg-white/10 transition-all uppercase flex items-center justify-center gap-3"
          >
            <Settings2 className="w-4 h-4 opacity-40 shrink-0" /> BACKSTAGE PASS
          </motion.button>
        </div>
      </div>

      <div className="flex gap-4 items-center text-[10px] font-black tracking-[0.4em] text-white/10 uppercase font-rock">
        <span>EST.2026</span>
        <div className="w-1.5 h-1.5 rounded-full bg-orange-600 shadow-[0_0_10px_rgba(234,88,12,0.8)]" />
        <span>AMP.FLOW</span>
      </div>
    </motion.div>
  );
}

function GameStage({ 
  selectedSong, canvasRef, score, combo, accuracy, statusMessage,
  youtubeUrl, onYoutubeUrlChange, syncAndPlay, pauseGame,
  charts, onChartsChange, difficulty, onDifficultyChange, onReload, onReset, onExit,
  countdown, gameStatus, onLanePress, onLaneRelease
}: {
  selectedSong: Song | null,
  canvasRef: React.RefObject<HTMLCanvasElement>,
  score: number,
  combo: number,
  accuracy: string,
  statusMessage: string,
  youtubeUrl: string,
  onYoutubeUrlChange: (url: string) => void,
  syncAndPlay: () => void,
  pauseGame: () => void,
  countdown: number | null,
  gameStatus: "idle" | "playing" | "complete",
  onLanePress: (idx: number) => void,
  onLaneRelease: (idx: number) => void,
  charts: any,
  onChartsChange: (charts: any) => void,
  difficulty: "easy" | "normal" | "expert",
  onDifficultyChange: (diff: "easy" | "normal" | "expert") => void,
  onReload: () => void,
  onReset: () => void,
  onExit: () => void
}) {
  const [showConfig, setShowConfig] = useState(false);
  const isPlaying = gameStatus === "playing";

  return (
    <motion.div 
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="relative z-10 h-screen w-full flex flex-col items-center select-none touch-none overflow-hidden bg-black"
    >
      {/* IMMERSIVE TOP HUD (Vertical Optimized) */}
      <motion.div 
        animate={{ 
          y: isPlaying ? -150 : 0,
          opacity: isPlaying ? 0 : 1 
        }}
        transition={{ duration: 0.5, ease: "easeInOut" }}
        className="fixed top-0 left-0 right-0 z-50 flex items-start justify-between px-6 py-12 pointer-events-auto"
      >
        <button 
          onClick={onExit}
          className="w-14 h-14 bg-white/5 rounded-xl flex items-center justify-center transition-all active:scale-90 border border-white/10 backdrop-blur-md hover:bg-white/10"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
        
        <div className="flex flex-col items-end gap-1">
          <div className="text-right">
             <div className="text-[10px] font-rock text-white/30 uppercase tracking-[0.2em] mb-1">SCORE</div>
             <div className="text-4xl font-black text-orange-500 font-rock tracking-tighter leading-none italic drop-shadow-[0_0_10px_rgba(234,88,12,0.3)]">
               {score.toLocaleString().padStart(8, '0')}
             </div>
          </div>
          <p className="text-[11px] font-marker text-white/50 uppercase tracking-widest mt-2 px-2 py-0.5 border-b border-orange-500/30">{accuracy}% ACC</p>
        </div>
      </motion.div>

      {/* CENTER HUD FOR COMBO */}
      <div className="absolute top-[35%] left-1/2 -translate-x-1/2 -translate-y-1/2 z-20 pointer-events-none">
        <AnimatePresence mode="wait">
          {countdown !== null && (
            <motion.div 
              key="countdown"
              initial={{ scale: 2, opacity: 0, rotate: -10 }}
              animate={{ scale: 1, opacity: 1, rotate: 0 }}
              exit={{ scale: 0.5, opacity: 0, rotate: 10 }}
              className="text-center"
            >
              <div className="text-[140px] font-rock italic text-orange-600 leading-none drop-shadow-[0_0_50px_rgba(234,88,12,0.5)]">
                {countdown > 0 ? countdown : "ROCK!"}
              </div>
              <div className="text-[12px] font-marker text-orange-500/50 uppercase tracking-[1em] mt-4 ml-4">GET READY</div>
            </motion.div>
          )}
          {countdown === null && combo > 0 && (
            <motion.div 
              key={combo}
              initial={{ scale: 0.8, opacity: 0, x: -20 }}
              animate={{ scale: 1, opacity: 1, x: 0 }}
              exit={{ scale: 1.2, opacity: 0, x: 20 }}
              className="text-center"
            >
              <div className="text-9xl font-rock italic text-white/10 leading-none drop-shadow-2xl">{combo}</div>
              <div className="text-[11px] font-marker text-white/5 uppercase tracking-[0.8em] mt-2 ml-4">COMBO</div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>


      {/* FULL SCREEN STAGE CORE */}
      <div 
        className="flex-1 w-full flex items-center justify-center relative overflow-hidden"
        onClick={() => {
          if (isPlaying) pauseGame();
        }}
      >
        <div className="absolute inset-x-0 top-0 h-1/4 bg-gradient-to-b from-black via-black/50 to-transparent z-10 pointer-events-none" />
        <div className="absolute inset-x-0 bottom-0 h-[40%] bg-gradient-to-t from-black via-black/80 to-transparent z-10 pointer-events-none" />
        
        <canvas
          ref={canvasRef}
          width={CANVAS_WIDTH}
          height={CANVAS_HEIGHT}
          className="relative z-0 h-full w-auto aspect-[430/820] bg-transparent"
        />

        {/* LARGE IMMERSIVE TOUCH PADS */}
        <div className="absolute inset-0 z-40 flex">
           {LANES.map((lane, i) => (
              <div 
                key={i}
                className="h-full flex-1 border-x border-white/5 flex flex-col justify-end items-center p-2 active:bg-white/5 transition-colors cursor-pointer touch-none"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onLanePress(i);
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                  onLaneRelease(i);
                }}
                onPointerLeave={(e) => {
                  e.stopPropagation();
                  onLaneRelease(i);
                }}
              >
                <motion.div 
                  className="w-full aspect-square rounded-full mb-[12%] shadow-[0_0_30px_rgba(0,0,0,0.5)] flex items-center justify-center relative touch-none pointer-events-none"
                  animate={{ 
                    backgroundColor: isPlaying ? `${lane.color}20` : "rgba(255,255,255,0.05)",
                    borderColor: isPlaying ? `${lane.color}50` : "rgba(255,255,255,0.1)",
                    scale: isPlaying ? 1 : 0.9,
                    opacity: isPlaying ? 1 : 0.3
                  }}
                  style={{ borderWidth: 2 }}
                >
                  <div className="text-[10px] font-black text-white/30 uppercase tracking-tighter">
                    {lane.key.toUpperCase()}
                  </div>
                </motion.div>
              </div>
           ))}
        </div>

        {/* FEEDBACK OVERLAY */}
        <div className="absolute top-[45%] left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none text-center z-30">
          <AnimatePresence mode="wait">
            <motion.div
              key={statusMessage}
              initial={{ opacity: 0, scale: 0.5, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 2 }}
              className="text-4xl font-black italic text-white/80 tracking-tighter drop-shadow-2xl uppercase"
            >
              {statusMessage.split('!')[0]}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      {/* IMMERSIVE BOTTOM HUD */}
      <motion.div 
        animate={{ 
          y: isPlaying ? 200 : 0,
          opacity: isPlaying ? 0 : 1 
        }}
        transition={{ duration: 0.5, ease: "easeInOut" }}
        className="fixed bottom-0 left-0 right-0 z-50 px-6 py-12 flex items-center justify-between bg-black/80 backdrop-blur-2xl pointer-events-auto border-t border-white/10 shadow-[0_-20px_50px_rgba(0,0,0,0.5)]"
      >
        <div className="flex items-center gap-4">
          <button 
            onClick={syncAndPlay}
            className="w-16 h-16 bg-orange-600 rounded-2xl flex items-center justify-center shadow-[0_5px_20px_rgba(234,88,12,0.4)] active:scale-90 transition-all group"
          >
            <Play className="w-8 h-8 fill-current group-hover:scale-110 transition-transform" />
          </button>
          <button 
            onClick={pauseGame}
            className="w-14 h-14 bg-white/5 rounded-2xl flex items-center justify-center border border-white/10 active:scale-95 transition-all text-white/40 hover:bg-white/10"
          >
            <Pause className="w-6 h-6" />
          </button>
        </div>

        <div className="flex-1 px-8">
           <div className="h-2 w-full bg-white/5 rounded-full overflow-hidden border border-white/5">
              <motion.div 
                className="h-full bg-gradient-to-r from-orange-500 to-red-500 shadow-[0_0_20px_rgba(234,88,12,0.6)]"
                initial={{ width: "0%" }}
                animate={{ width: isPlaying ? "100%" : "0%" }}
                transition={{ duration: isPlaying ? 180 : 0.5, ease: isPlaying ? "linear" : "easeOut" }}
              />
           </div>
        </div>

        <button 
          onClick={() => setShowConfig(!showConfig)}
          className="w-14 h-14 bg-white/5 rounded-2xl flex items-center justify-center border border-white/10 text-white/40 hover:bg-white/10"
        >
          <Settings2 className="w-6 h-6" />
        </button>
      </motion.div>

      <div className="hidden">
        <div id="youtube-player" />
      </div>

      {/* CONFIG MODAL */}
      <AnimatePresence>
        {showConfig && (
          <motion.div 
            initial={{ opacity: 0, backdropFilter: "blur(0px)" }}
            animate={{ opacity: 1, backdropFilter: "blur(20px)" }}
            exit={{ opacity: 0, backdropFilter: "blur(0px)" }}
            className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-6"
          >
             <motion.div 
              initial={{ scale: 0.9, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.9, y: 20 }}
              className="bg-[#0a0a0a] border border-white/10 w-full max-w-2xl rounded-[3rem] p-12 relative shadow-2xl"
             >
                <button 
                  onClick={() => setShowConfig(false)}
                  className="absolute top-8 right-8 text-white/20 hover:text-white"
                >
                  <Plus className="w-8 h-8 rotate-45" />
                </button>

                <h3 className="text-3xl font-black italic tracking-tighter mb-10">STAGE_PARAM</h3>
                
                <div className="space-y-10">
                   <div className="space-y-4">
                      <label className="text-[10px] font-black uppercase text-white/20 tracking-[0.4em] ml-2">Stage Status</label>
                      <div className="bg-white/5 border border-white/10 rounded-2xl p-6">
                        <div className="text-[9px] font-black text-blue-500 uppercase tracking-widest mb-2">Active Protocol</div>
                        <div className="text-xl font-black italic text-white uppercase tracking-tighter">{selectedSong?.title} [{difficulty}]</div>
                      </div>
                   </div>

                   <div className="space-y-4">
                      <label className="text-[10px] font-black uppercase text-white/20 tracking-[0.4em] ml-2">YouTube Data Link</label>
                      <input 
                        className="w-full bg-black border border-white/10 rounded-2xl py-5 px-6 text-xs font-mono text-blue-400 focus:border-blue-500/50 outline-none"
                        value={youtubeUrl}
                        onChange={e => onYoutubeUrlChange(e.target.value)}
                      />
                   </div>

                   <button 
                    onClick={() => { onReload(); setShowConfig(false); }}
                    className="w-full bg-blue-600 text-white py-6 rounded-3xl font-black text-xs tracking-widest uppercase hover:bg-blue-500 transition-all active:scale-95 shadow-xl"
                   >
                     Re-Sync Stage
                   </button>

                   <button 
                    onClick={() => { onExit(); setShowConfig(false); }}
                    className="w-full bg-white/5 border border-white/10 text-white/30 py-4 rounded-2xl font-black text-[10px] tracking-widest uppercase hover:bg-red-600 hover:text-white transition-all"
                   >
                     Terminate Protocol
                   </button>
                </div>
             </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

function LevelSelectView({ selectedSong, difficulty, onDifficultyChange, onStart, onBack }: { 
  selectedSong: Song | null, 
  difficulty: "easy" | "normal" | "expert",
  onDifficultyChange: (d: "easy" | "normal" | "expert") => void,
  onStart: () => void,
  onBack: () => void
}) {
  if (!selectedSong) return null;

  const difficulties = [
    { id: "easy", label: "WARMUP", color: "text-green-400", bg: "bg-green-500/10", border: "border-green-500/20", glow: "shadow-[0_0_20px_rgba(34,197,94,0.3)]", accent: "from-green-500 to-green-600", desc: "Easy rhythms. Keep the beat alive." },
    { id: "normal", label: "ROCKSTAR", color: "text-orange-400", bg: "bg-orange-500/10", border: "border-orange-500/20", glow: "shadow-[0_0_20px_rgba(249,115,22,0.3)]", accent: "from-orange-500 to-orange-600", desc: "True rock intensity. Shred the chords." },
    { id: "expert", label: "LEGEND", color: "text-red-500", bg: "bg-red-500/10", border: "border-red-500/20", glow: "shadow-[0_0_20px_rgba(239,68,68,0.3)]", accent: "from-red-600 to-red-700", desc: "Extreme speed. For the ultimate masters." }
  ] as const;

  return (
    <motion.div 
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="relative z-10 flex-1 flex flex-col p-6 overflow-y-auto pt-10"
    >
      <header className="flex justify-between items-start mb-12">
        <button 
          onClick={onBack}
          className="w-12 h-12 rounded-xl bg-white/5 flex items-center justify-center border border-white/10 hover:bg-white/10 transition-colors"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
        <div className="text-right">
          <h1 className="text-4xl font-rock italic tracking-tighter uppercase leading-none text-white">{selectedSong.title}</h1>
          <p className="text-[11px] font-marker text-orange-500 uppercase tracking-widest mt-2">{selectedSong.artist}</p>
        </div>
      </header>

      <div className="flex-1 flex flex-col gap-6 py-4">
        {difficulties.map((diff) => (
          <motion.div
            key={diff.id}
            whileTap={{ scale: 0.98 }}
            onClick={() => onDifficultyChange(diff.id)}
            className={`cursor-pointer grow p-6 rounded-2xl border-2 transition-all relative overflow-hidden group ${
              difficulty === diff.id 
                ? `${diff.bg} ${diff.border.replace('20', '60')} ${diff.glow} scale-[1.02] z-10` 
                : 'bg-white/[0.02] border-white/5 opacity-40 grayscale'
            }`}
          >
            <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 transition-opacity">
              <Flame className="w-12 h-12" />
            </div>

            <div className={`text-[10px] font-rock uppercase tracking-[0.4em] mb-2 ${diff.color}`}>{diff.label}</div>
            <h3 className="text-3xl font-rock italic tracking-tighter mb-2 text-white">
              {diff.id === 'expert' ? 'SHRED_X' : diff.id === 'normal' ? 'STAGE_05' : 'OPEN_01'}
            </h3>
            <p className="text-[10px] font-medium text-white/50 leading-relaxed max-w-[200px] mb-4">{diff.desc}</p>
            
            <div className="flex items-center gap-1">
               {[1,2,3,4,5,6,7].map(i => (
                 <div 
                   key={i} 
                   className={`h-1.5 flex-1 rounded-full ${
                     i <= (diff.id === 'easy' ? 3 : diff.id === 'normal' ? 5 : 7) 
                     ? (difficulty === diff.id ? `bg-gradient-to-r ${diff.accent}` : 'bg-white/20') 
                     : 'bg-white/5'
                   }`} 
                 />
               ))}
            </div>
          </motion.div>
        ))}
      </div>

      <motion.button 
        whileHover={{ scale: 1.05 }}
        whileTap={{ scale: 0.95 }}
        onClick={onStart}
        className="w-full bg-gradient-to-r from-orange-600 to-red-600 text-white py-6 rounded-2xl font-rock text-xl tracking-widest transition-all shadow-[0_15px_50px_rgba(234,88,12,0.4)] uppercase mt-10 mb-12 flex items-center justify-center gap-5 group"
      >
        <Play className="w-6 h-6 fill-current group-hover:scale-125 transition-transform" />
        START CONCERT
      </motion.button>
    </motion.div>
  );
}

function StatsCard({ icon, label, value, color }: { icon: React.ReactNode, label: string, value: string, color: string }) {
  return (
    <div className="bg-white/5 border border-white/10 rounded-2xl p-6 transition-all group hover:bg-white/10">
      <div className="flex items-center gap-3 mb-2 text-[10px] font-black uppercase text-white/20 tracking-widest">
        {icon} {label}
      </div>
      <div className={`text-3xl font-black italic tracking-tighter ${color}`}>{value}</div>
    </div>
  );
}

function AdminAuthView({ password, onPasswordChange, onSubmit, onBack }: { 
  password: string, 
  onPasswordChange: (v: string) => void, 
  onSubmit: () => void,
  onBack: () => void
}) {
  return (
    <motion.div 
      initial={{ scale: 0.9, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      className="fixed inset-0 z-50 bg-black/98 backdrop-blur-3xl flex flex-col items-center justify-between p-12 py-24"
    >
      <div className="text-center">
        <div className="w-24 h-24 bg-orange-600/10 rounded-[1.5rem] flex items-center justify-center mx-auto mb-8 text-orange-500 shadow-[0_0_40px_rgba(234,88,12,0.15)] border border-orange-500/20">
          <Lock className="w-10 h-10" />
        </div>
        <h2 className="text-3xl font-rock text-white mb-2 italic uppercase tracking-tighter">Backstage Pass</h2>
        <p className="text-white/20 text-[10px] font-marker uppercase tracking-[0.4em]">Crew_Identity_Verification</p>
      </div>

      <div className="max-w-md w-full">
        <input 
          type="password"
          value={password}
          onChange={(e) => onPasswordChange(e.target.value)}
          placeholder="PASSCODE"
          className="w-full bg-white/5 border border-white/10 rounded-2xl py-8 px-6 text-center text-3xl font-rock text-orange-500 tracking-[0.5em] focus:bg-white/10 outline-none transition-all mb-8 placeholder:text-white/5 placeholder:font-sans"
        />

        <button 
          onClick={onSubmit}
          className="w-full bg-orange-600 hover:bg-orange-500 text-white py-7 rounded-2xl font-rock text-xl tracking-widest transition-all active:scale-95 shadow-[0_15px_40px_rgba(234,88,12,0.3)] uppercase"
        >
          Verify Crew
        </button>
      </div>
        
      <button 
        onClick={onBack}
        className="text-white/10 text-[10px] font-rock uppercase tracking-[0.4em] hover:text-orange-500 transition-colors"
      >
        Abort_Access
      </button>
    </motion.div>
  );
}

function AdminPanel({ songs, onSave, onDelete, onBack, currentUser, onLogin }: { 
  songs: Song[], 
  onSave: (song: any) => void, 
  onDelete: (id: string) => void,
  onBack: () => void,
  currentUser: User | null,
  onLogin: () => void
}) {
  const [editingSong, setEditingSong] = useState<Partial<Song> | null>(null);
  const [search, setSearch] = useState("");

  const filteredSongs = songs.filter(s => 
    s.title.toLowerCase().includes(search.toLowerCase()) || 
    s.artist.toLowerCase().includes(search.toLowerCase())
  );

  const emptySong = {
    title: "",
    artist: "",
    youtubeUrl: "",
    charts: { easy: "", normal: "", expert: "" }
  };

  return (
    <div className="flex flex-col h-full bg-[#050505] text-white p-6 relative z-30">
      <header className="flex justify-between items-center mb-10 pt-4">
        <div>
           <h1 className="text-4xl font-rock italic tracking-tighter uppercase leading-none">Backstage</h1>
           <p className="text-[10px] font-marker text-orange-500 uppercase tracking-[0.5em] mt-2">Stage_Management_v2</p>
        </div>
        <button onClick={onBack} className="w-12 h-12 bg-white/5 rounded-xl flex items-center justify-center border border-white/10 hover:bg-white/10 transition-colors">
           <ChevronLeft className="w-6 h-6" />
        </button>
      </header>

      {!currentUser ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center">
            <ShieldAlert className="w-16 h-16 text-red-500/20 mb-6" />
            <p className="text-white/30 text-[10px] font-black uppercase tracking-widest mb-10">Persistence Auth Needed</p>
            <button 
                onClick={onLogin}
                className="bg-blue-600 px-10 py-5 rounded-2xl font-black text-[10px] tracking-widest uppercase italic shadow-2xl"
            >
                Firebase_Login
            </button>
        </div>
      ) : (
        <div className="flex-1 flex flex-col overflow-hidden">
          {editingSong ? (
             <div className="flex-1 flex flex-col overflow-y-auto pr-2 gap-6 pb-20">
                <div className="flex justify-between items-center bg-white/5 p-4 rounded-2xl border border-white/10">
                   <h2 className="text-xs font-black uppercase italic">{editingSong.id ? "Edit_Song" : "New_Song"}</h2>
                   <button onClick={() => setEditingSong(null)} className="text-[10px] font-black uppercase text-white/30">Cancel</button>
                </div>

                <div className="space-y-4">
                   <div className="bg-white/5 p-6 rounded-[2rem] border border-white/10 space-y-4">
                      <input 
                        className="w-full bg-black/40 border border-white/10 rounded-xl py-4 px-5 text-xs font-bold"
                        value={editingSong.title}
                        onChange={e => setEditingSong({...editingSong, title: e.target.value})}
                        placeholder="Song_Title"
                      />
                      <input 
                        className="w-full bg-black/40 border border-white/10 rounded-xl py-4 px-5 text-xs font-bold"
                        value={editingSong.artist}
                        onChange={e => setEditingSong({...editingSong, artist: e.target.value})}
                        placeholder="Artist_Name"
                      />
                      <input 
                        className="w-full bg-black/40 border border-white/10 rounded-xl py-4 px-5 text-xs font-mono text-blue-400"
                        value={editingSong.youtubeUrl}
                        onChange={e => setEditingSong({...editingSong, youtubeUrl: e.target.value})}
                        placeholder="YouTube_URL"
                      />
                   </div>

                   {(['easy', 'normal', 'expert'] as const).map(diff => (
                     <div key={diff} className="bg-white/5 p-6 rounded-[2rem] border border-white/10 space-y-3">
                        <label className="text-[8px] font-black uppercase text-blue-400 tracking-widest">Chart_{diff}</label>
                        <textarea 
                          className="w-full bg-black/40 border border-white/10 rounded-xl p-4 text-[10px] font-mono h-32"
                          value={editingSong.charts?.[diff] || ""}
                          onChange={e => setEditingSong({
                            ...editingSong, 
                            charts: { ...editingSong.charts!, [diff]: e.target.value } 
                          })}
                        />
                     </div>
                   ))}

                   <button 
                     onClick={() => onSave(editingSong)}
                     className="w-full bg-blue-600 py-6 rounded-[2rem] font-black text-xs tracking-[0.4em] italic uppercase"
                   >
                     Commit_Changes
                   </button>
                </div>
             </div>
          ) : (
            <>
              <div className="relative mb-6">
                <Search className="absolute left-6 top-1/2 -translate-y-1/2 w-4 h-4 text-white/20" />
                <input 
                  type="text" 
                  placeholder="FIND_ENTRY..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  className="w-full bg-white/5 border border-white/10 rounded-2xl py-4 pl-14 pr-6 text-[10px] font-black outline-none uppercase"
                />
              </div>

              <div className="flex-1 overflow-y-auto space-y-3 pr-2 scrollbar-hide pb-20">
                {filteredSongs.map(song => (
                  <div key={song.id} className="bg-white/5 border border-white/10 p-5 rounded-2xl flex justify-between items-center group">
                    <div className="flex-1 overflow-hidden mr-4">
                      <h4 className="font-black text-sm truncate text-white italic uppercase tracking-tighter">{song.title}</h4>
                      <p className="text-[8px] text-white/30 font-black uppercase truncate tracking-widest">{song.artist}</p>
                    </div>
                    <div className="flex gap-2">
                       <button onClick={() => setEditingSong(song)} className="p-3 bg-white/5 rounded-xl border border-white/10 text-blue-400"><Settings2 className="w-4 h-4" /></button>
                       <button onClick={() => onDelete(song.id)} className="p-3 bg-white/5 rounded-xl border border-white/10 text-red-500"><Trash2 className="w-4 h-4" /></button>
                    </div>
                  </div>
                ))}
              </div>

              <button 
                onClick={() => setEditingSong(emptySong)}
                className="fixed bottom-10 left-1/2 -translate-x-1/2 bg-blue-600 px-8 py-4 rounded-full font-black text-[10px] tracking-widest uppercase italic shadow-2xl flex items-center gap-3 border border-white/20"
              >
                <Plus className="w-4 h-4" /> New_Entry
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

