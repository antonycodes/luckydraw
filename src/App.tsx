import React, { useState, useEffect, useRef } from 'react';
import confetti from 'canvas-confetti';
import AdminPanel from './AdminPanel';
import { DrawModeSelect } from './DrawModeSelect';
import { DEFAULT_BACKGROUND_EFFECTS, normalizeBackgroundEffects, sameBackgroundEffects, type BackgroundEffects } from './backgroundEffects';
import { runSequentialDraw, type DrawCandidate, type SequentialDisplay } from './sequentialDraw';
import './admin.css';
import { onCommandChange, onStateChange, onWinnersChange, sendCommand, updateStateField, saveWinners, saveCandidates, detachListeners, setActiveSession, createSession, joinSession, ensureSessionAuth, normalizeSessionId, isValidSessionId } from './firebase';
import { hasOfflineState, loadOfflineState, sendOfflineCommand, subscribeOffline, updateOfflineState } from './offline';

// --- Theme ---
const DEFAULT_CONGRATS = 'THÀNH VIÊN S-STUDENT';
const DEFAULT_LOGO = '/Chibi head.png';
const DEFAULT_BG = 'radial-gradient(ellipse at 50% 35%, #2a0202 0%, #120000 55%, #000000 100%)';
const DEFAULT_THEME = '#dc2626';
const THEME_PRESETS = [
    { name: 'Đỏ', color: '#dc2626' },
    { name: 'Xanh dương', color: '#2563eb' },
    { name: 'Tím', color: '#9333ea' },
    { name: 'Vàng', color: '#ca8a04' },
    { name: 'Xanh lá', color: '#16a34a' },
];
const safeTheme = (value: unknown) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : DEFAULT_THEME;
const themeStyle = (color: string, bgImage: string) => ({
    '--theme': color,
    '--background-image': bgImage === DEFAULT_BG ? 'radial-gradient(ellipse at 50% 35%, color-mix(in srgb, var(--theme) 20%, black) 0%, color-mix(in srgb, var(--theme) 8%, black) 55%, #000 100%)' : bgImage,
} as React.CSSProperties);
const backgroundEffectStyle = (effects: BackgroundEffects) => ({
    '--background-blur': `${effects.blur}px`,
    '--background-opacity': effects.opacity / 100,
    '--background-grayscale': effects.grayscale ? 1 : 0,
} as React.CSSProperties);
const confettiColors = (color: string) => [color, '#ffd166', '#ffffff'];

const SAMPLE_DATA_STR = "20240001, Nguyễn Hoàng Long\n20240002, Trịnh Thu Hà\n20240003, Lý Quốc Bảo\n20240004, Dương Minh Đức\n20240005, Nguyễn Thảo Vy\n20240006, Trần Gia Bảo\n20240007, Lê Phương Anh\n20240008, Phạm Đức Anh\n20240009, Võ Khánh Linh\n20240010, Huỳnh Nhật Minh\n20240011, Đinh Quang Huy\n20240012, Cao Bảo Ngọc\n20240013, Mai Anh Tuấn\n20240014, Tạ Ngọc Mai\n20240015, Ngô Minh Khang\n20240016, Phan Gia Linh\n20240017, Đoàn Quốc Việt\n20240018, Trương Khả Hân\n20240019, Hồ Thanh Phong\n20240020, Vũ Bảo Trâm";

const PAGE_SIZE = 30;

// --- Utils ---
const triggerModalConfetti = (color: string) => {
    const duration = 3000;
    const end = Date.now() + duration;
    (function frame() {
        confetti({ particleCount: 5, angle: 60, spread: 55, origin: { x: 0 }, colors: confettiColors(color) });
        confetti({ particleCount: 5, angle: 120, spread: 55, origin: { x: 1 }, colors: confettiColors(color) });
        if (Date.now() < end) requestAnimationFrame(frame);
    }());
};

const parseCandidateLine = (line: string) => {
    let parts = line.includes('\t') ? line.split('\t') : line.split(',');
    if (parts.length < 2) parts = line.split('-');
    if (parts.length >= 2) return { id: parts[0].trim(), name: parts.slice(1).join(' ').trim() };
    return { id: line.trim(), name: '' };
};

const parseCandidates = (text: string) => text.split(/\r?\n/).filter(line => line.trim() !== '').map(parseCandidateLine);

const parseEditableCandidates = (text: string) => text.split(/\r?\n/).map(parseCandidateLine);

const serializeCandidates = (candidates: any[]) => candidates
    .map(candidate => candidate.name ? `${candidate.id}, ${candidate.name}` : candidate.id)
    .join('\n');

const splitCandidateColumns = (text: string) => {
    const rows = parseEditableCandidates(text);
    return {
        ids: rows.map(candidate => candidate.id).join('\n'),
        names: rows.map(candidate => candidate.name).join('\n')
    };
};

const combineCandidateColumns = (ids: string, names: string) => {
    if (!ids.trim() && !names.trim()) return '';
    const idRows = ids.split(/\r?\n/);
    const nameRows = names.split(/\r?\n/);
    const rowCount = Math.max(idRows.length, nameRows.length);
    return Array.from({ length: rowCount }, (_, index) => `${idRows[index]?.trim() || ''}\t${nameRows[index]?.trim() || ''}`).join('\n').trimEnd();
};

const getDuplicateIds = (candidates: any[]) => {
    const counts = new Map<string, { id: string; rows: Array<{ line: number; name: string }> }>();
    candidates.forEach((candidate, index) => {
        const id = String(candidate.id || '').trim();
        const normalized = id.toLowerCase();
        if (!normalized) return;
        const existing = counts.get(normalized);
        const row = { line: index + 1, name: String(candidate.name || '').trim() };
        if (existing) existing.rows.push(row);
        else counts.set(normalized, { id, rows: [row] });
    });
    return Array.from(counts.values()).filter(item => item.rows.length > 1);
};

const maskIdentifier = (id: string) => {
    if (!id || id.includes('*')) return id;
    if (id.length <= 4) return '*'.repeat(id.length);
    if (id.length <= 7) return `${id[0]}****${id.slice(-1)}`;
    return `${id.slice(0, 3)}****${id.slice(-4)}`;
};

const maskDisplayIdentifier = (id: string, shouldMask: boolean) =>
    shouldMask && id && !id.includes('READY') ? maskIdentifier(id) : id;

const getSeamlessList = (candidates: any[]) => {
    if (candidates.length === 0) return [];
    const ids = candidates.map(c => c.id || c);
    const base: string[] = [];
    for (let i = 0; i < 6; i++) {
        base.push(ids[Math.floor(Math.random() * ids.length)]);
    }
    return [...base, ...base];
};

const getAdaptiveFontSize = (text: string, baseVw = 10, maxVw = 12) => {
    if (!text) return `${baseVw}vw`;
    const N = text.length;
    if (N <= 6) {
        return `clamp(3rem, ${baseVw}vw, ${maxVw}rem)`;
    }
    // Scale down linearly for N > 6
    const calculatedVw = (6 / N) * baseVw;
    const calculatedMaxRem = (6 / N) * maxVw;
    return `clamp(1.5rem, ${calculatedVw}vw, ${calculatedMaxRem}rem)`;
};

// --- Components ---
// Shrinks its single-line content to fit the container width, so text never wraps.
const FitText = ({ children, className = '' }: { children: React.ReactNode; className?: string }) => {
    const boxRef = useRef<HTMLDivElement>(null);
    const textRef = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        const box = boxRef.current, el = textRef.current;
        if (!box || !el) return;
        const fit = () => {
            el.style.fontSize = '';
            const avail = box.clientWidth;
            const natural = el.scrollWidth;
            if (avail > 0 && natural > avail) {
                const base = parseFloat(getComputedStyle(el).fontSize);
                el.style.fontSize = `${(base * avail / natural).toFixed(2)}px`;
            }
        };
        fit();
        const ro = new ResizeObserver(fit);
        ro.observe(box);
        return () => ro.disconnect();
    }, [children]);
    return (
        <div ref={boxRef} className={`w-full text-center overflow-visible ${className}`}>
            <span ref={textRef} className="inline-block whitespace-nowrap align-top overflow-visible">
                {children}
            </span>
        </div>
    );
};

const LuckyWheel = ({ isRolling, logo = DEFAULT_LOGO }: { isRolling: boolean; logo?: string }) => {
    const CX = 250, CY = 262, R = 200;
    const wedges = Array.from({ length: 20 }, (_, i) => {
        const a0 = (i / 20) * Math.PI * 2 - Math.PI / 2;
        const a1 = ((i + 1) / 20) * Math.PI * 2 - Math.PI / 2;
        return {
            d: `M${CX} ${CY} L${CX + R * Math.cos(a0)} ${CY + R * Math.sin(a0)} A${R} ${R} 0 0 1 ${CX + R * Math.cos(a1)} ${CY + R * Math.sin(a1)} Z`,
            red: i % 2 === 0
        };
    });
    const bulbs = Array.from({ length: 18 }, (_, i) => {
        const angle = (i / 18) * Math.PI * 2 - Math.PI / 2;
        return { x: CX + (R + 13) * Math.cos(angle), y: CY + (R + 13) * Math.sin(angle), even: i % 2 === 0 };
    });
    return (
        <svg viewBox="0 0 500 505" className="w-full h-full" aria-hidden="true">
            <defs>
                <radialGradient id="hubFace" cx="38%" cy="32%" r="85%">
                    <stop offset="0%" stopColor="color-mix(in srgb, var(--theme) 18%, black)" />
                    <stop offset="100%" stopColor="color-mix(in srgb, var(--theme) 5%, black)" />
                </radialGradient>
                <filter id="neonGlow" x="-60%" y="-60%" width="220%" height="220%">
                    <feGaussianBlur stdDeviation="4" result="blur" />
                    <feMerge>
                        <feMergeNode in="blur" />
                        <feMergeNode in="SourceGraphic" />
                    </feMerge>
                </filter>
                <filter id="neonGlowWide" x="-80%" y="-80%" width="260%" height="260%">
                    <feGaussianBlur stdDeviation="9" result="blur" />
                    <feMerge>
                        <feMergeNode in="blur" />
                        <feMergeNode in="SourceGraphic" />
                    </feMerge>
                </filter>
                <clipPath id="hubClip">
                    <circle cx={CX} cy={CY} r="52" />
                </clipPath>
            </defs>

            {/* Halo + rim band with bulbs */}
            <circle cx={CX} cy={CY} r={R + 13} fill="none" stroke="color-mix(in srgb, var(--theme) 25%, transparent)" strokeWidth="18" filter="url(#neonGlowWide)" />
            <circle cx={CX} cy={CY} r={R + 13} fill="none" stroke="color-mix(in srgb, var(--theme) 9%, black)" strokeWidth="24" />
            <circle cx={CX} cy={CY} r={R + 26} fill="none" stroke="var(--theme)" strokeWidth="2.5" filter="url(#neonGlow)" />
            <circle cx={CX} cy={CY} r={R + 1} fill="none" stroke="var(--theme)" strokeWidth="2.5" filter="url(#neonGlow)" />

            {/* Alternating colored and dark wedges */}
            <circle cx={CX} cy={CY} r={R} fill="color-mix(in srgb, var(--theme) 8%, black)" />
            <g className={isRolling ? 'wheel-spinning' : ''} style={{ transformOrigin: `${CX}px ${CY}px` }}>
                {wedges.map((w, i) => (
                    <path key={i} d={w.d} fill={w.red ? 'color-mix(in srgb, var(--theme) 72%, black)' : 'color-mix(in srgb, var(--theme) 10%, black)'} />
                ))}
            </g>

            {/* Rim bulbs */}
            {bulbs.map((b, i) => (
                <circle key={i} cx={b.x} cy={b.y} r="5.5" fill="#fff8f8" filter="url(#neonGlow)" className={b.even ? 'bulb-a' : 'bulb-b'} />
            ))}

            {/* Mascot hub */}
            <circle cx={CX} cy={CY} r="66" fill="url(#hubFace)" />
            <circle cx={CX} cy={CY} r="58" fill="#ffffff" />
            <image href={logo || DEFAULT_LOGO} x={CX - 46} y={CY - 46} width="92" height="92" clipPath="url(#hubClip)" preserveAspectRatio="xMidYMid meet" />
            <circle cx={CX} cy={CY} r="62" fill="none" stroke="var(--theme)" strokeWidth="3" filter="url(#neonGlow)" />

            {/* Top pointer */}
            <polygon points={`${CX - 26},6 ${CX + 26},6 ${CX},56`} fill="var(--theme)" stroke="color-mix(in srgb, var(--theme) 70%, white)" strokeWidth="2" filter="url(#neonGlow)" />
        </svg>
    );
};

const NumberReel = ({ prevId, id, nextId, isRolling }: { prevId: string, id: string, nextId: string, isRolling: boolean }) => {
    const isMainMessage = id === "ARE YOU READY ?" || id.includes("READY") || !id;

    // Base clamp dimensions: base values are N=6 length equivalents in vw and max-rem
    const middleStyle = {
        fontSize: getAdaptiveFontSize(id, 9.5, 12.5)
    };
    return (
        <div className="relative h-[15rem] md:h-[28rem] flex flex-col items-center justify-center overflow-hidden w-full select-none">
            {/* The slot machine cylinder container */}
            <div className="flex flex-col items-center justify-center transition-all w-full overflow-visible">
                {/* Top Number */}
                <div style={{ fontSize: getAdaptiveFontSize(id, 9.5, 12.5) }} className="h-[3rem] md:h-[7rem] flex items-center justify-center opacity-30 blur-[0.5px] transition-all duration-300 w-full select-none overflow-hidden">
                    <div className={`text-[70%] font-extrabold text-white/50 font-sans tracking-tight overflow-visible tabular-nums whitespace-nowrap ${isRolling ? 'slot-sub-rolling' : ''}`}>
                        {isMainMessage ? "" : prevId}
                    </div>
                </div>

                {/* Middle (Active) Number */}
                <div className="h-[7rem] md:h-[14rem] flex items-center justify-center opacity-100 scale-100 transition-all duration-300 relative z-10 w-full select-none overflow-visible">
                    <div
                        style={middleStyle}
                        className={`font-extrabold text-white font-sans tracking-tight display-text overflow-visible transition-all duration-300 whitespace-nowrap ${isRolling ? 'blur-[0.5px]' : ''} ${isMainMessage ? '' : 'tabular-nums'}`}
                    >
                        {id}
                    </div>
                </div>

                {/* Bottom Number */}
                <div style={{ fontSize: getAdaptiveFontSize(id, 9.5, 12.5) }} className="h-[3rem] md:h-[7rem] flex items-center justify-center opacity-30 blur-[0.5px] transition-all duration-300 w-full select-none overflow-hidden">
                    <div className={`text-[70%] font-extrabold text-white/50 font-sans tracking-tight overflow-visible tabular-nums whitespace-nowrap ${isRolling ? 'slot-sub-rolling' : ''}`}>
                        {isMainMessage ? "" : nextId}
                    </div>
                </div>
            </div>
        </div>
    );
};

const MultiNumberReel = ({ ids, prevId, nextId, isRolling, showOrder }: { ids: string[]; prevId: string; nextId: string; isRolling: boolean; showOrder: boolean }) => (
    <div className="relative h-auto min-h-[22rem] md:min-h-[36rem] w-full flex flex-col items-center justify-center select-none">
        {ids.length < 5 && (
            <div style={{ fontSize: getAdaptiveFontSize(ids[0] || '', 9.5, 12.5) }} className="h-[2rem] md:h-[7rem] w-full flex items-center justify-center opacity-30 blur-[0.5px] overflow-hidden">
                <div className={`w-full items-center gap-4 ${showOrder ? 'mx-auto grid max-w-[95%] grid-cols-[1.75em_minmax(0,1fr)]' : 'flex justify-center'}`}>
                    {showOrder && <span aria-hidden="true" />}
                    <div style={{ fontSize: '70%' }} className={`text-center font-extrabold text-white/50 font-sans tracking-tight tabular-nums whitespace-nowrap ${isRolling ? 'slot-sub-rolling' : ''}`}>{prevId}</div>
                </div>
            </div>
        )}
        <div className="w-full flex flex-col items-center justify-center gap-[10px] shrink-0">
            {ids.map((id, index) => (
                <div key={index} style={{ fontSize: getAdaptiveFontSize(id, 9.5, 12.5) }} className={`shrink-0 w-full items-center gap-4 ${showOrder ? 'mx-auto grid max-w-[95%] grid-cols-[1.75em_minmax(0,1fr)]' : 'flex justify-center'}`}>
                    {showOrder && <span className="display-text inline-flex h-[1.75em] w-[1.75em] shrink-0 items-center justify-center rounded-full border-[0.06em] border-white text-[0.49em] font-bold leading-none text-white">{String(index + 1).padStart(2, '0')}</span>}
                    <FitText className={`font-extrabold text-white font-sans tracking-tight display-text tabular-nums ${isRolling ? 'blur-[0.5px]' : ''}`}>
                        {id}
                    </FitText>
                </div>
            ))}
        </div>
        {ids.length < 5 && (
            <div style={{ fontSize: getAdaptiveFontSize(ids[0] || '', 9.5, 12.5) }} className="h-[2rem] md:h-[7rem] w-full flex items-center justify-center opacity-30 blur-[0.5px] overflow-hidden">
                <div className={`w-full items-center gap-4 ${showOrder ? 'mx-auto grid max-w-[95%] grid-cols-[1.75em_minmax(0,1fr)]' : 'flex justify-center'}`}>
                    {showOrder && <span aria-hidden="true" />}
                    <div style={{ fontSize: '70%' }} className={`text-center font-extrabold text-white/50 font-sans tracking-tight tabular-nums whitespace-nowrap ${isRolling ? 'slot-sub-rolling' : ''}`}>{nextId}</div>
                </div>
            </div>
        )}
    </div>
);

const SequentialNumberReel = ({ display, maskId }: { display: SequentialDisplay; maskId: boolean }) => (
    <div className="w-full select-none" role="list" aria-label="Kết quả quay lần lượt">
        {Array.from({ length: display.count }, (_, index) => {
            const winner = display.revealed[index];
            const active = display.activeIndex === index;
            return (
                <div key={index} role="listitem" aria-label={`Dòng ${index + 1}: ${winner ? 'Đã chốt' : active ? 'Đang quay' : 'Chờ quay'}`} style={{ minHeight: display.count > 3 ? 'clamp(5rem, 12vh, 7rem)' : 'clamp(6rem, 15vh, 9rem)' }} className={`grid grid-cols-[clamp(2rem,3.5vw,4.5rem)_minmax(0,1fr)] items-center gap-x-3 py-3 md:py-4 ${index < display.count - 1 ? 'border-b border-white/40' : ''}`}>
                    <span className={`display-text inline-flex aspect-square items-center justify-center rounded-full border-[3px] text-lg font-bold md:text-[clamp(1rem,1.8vw,2rem)] ${winner || active ? 'border-white text-white' : 'border-white/40 text-white/60'}`}>{String(index + 1).padStart(2, '0')}</span>
                    <div className="min-w-0">
                        {winner ? (
                            <div className="animate-fade-in" aria-live="polite">
                                <FitText className={`font-extrabold uppercase text-yellow-300 neon-text-gold leading-tight ${display.count > 3 ? 'text-lg md:text-[clamp(1rem,2.2vw,2.5rem)]' : 'text-xl md:text-[clamp(1.25rem,2.8vw,3.5rem)]'}`}>{winner.name || '(Không có tên)'}</FitText>
                                <FitText className="mt-1 font-bold text-white display-text tracking-widest text-lg md:text-[clamp(1rem,2.2vw,2.75rem)]">{maskDisplayIdentifier(winner.id, maskId)}</FitText>
                            </div>
                        ) : active ? (
                            <>
                                <FitText className="mb-1 text-xs md:text-sm font-semibold uppercase tracking-widest text-white/80">Đang quay...</FitText>
                                <FitText className="font-extrabold text-white display-text tabular-nums text-2xl md:text-[clamp(1.5rem,3.5vw,4rem)]">{maskDisplayIdentifier(display.rollingId, maskId)}</FitText>
                            </>
                        ) : <FitText className="text-lg md:text-2xl font-semibold text-white/60">Chờ quay</FitText>}
                    </div>
                </div>
            );
        })}
    </div>
);

const Stage = ({
    displayId, displayPrevId, displayNextId, displayName, showName, isRolling,
    showControls = true, onSpin, isSpinning, wheelLogo = '', showModal = false, maskId = false, multiDisplayIds = null, showWinnerOrder = false, sequentialDisplay = null
}: any) => {
    const visibleId = maskDisplayIdentifier(displayId, maskId);
    const visiblePrevId = maskDisplayIdentifier(displayPrevId, maskId);
    const visibleNextId = maskDisplayIdentifier(displayNextId, maskId);

    return (
        <div className={`w-full ${showControls ? 'glass-panel-stage rounded-3xl p-6 pb-35' : 'h-full'} flex flex-col items-center justify-center relative overflow-hidden min-h-[70vh] md:min-h-[90vh] ${showControls ? 'pb-35' : ''}`}>
            <div className={`w-full flex-grow flex flex-col md:flex-row items-center justify-center gap-6 md:gap-12 px-6 md:px-16 mt-4 transition-all duration-500 ${showModal ? 'opacity-0 scale-90' : 'opacity-100 scale-100'}`}>
                <div className="relative flex-1 flex flex-col items-center justify-center min-w-0 w-full md:translate-y-5">
                    <div className="absolute w-[80%] h-[80%] bg-red-000 rounded-full filter blur-3xl opacity-30 -z-10"></div>
                    {/* Spacer to center the main text vertically by balancing the displayName below */}
                    {!sequentialDisplay && <div className="text-2xl md:text-4xl mt-4 min-h-12 invisible select-none pointer-events-none" aria-hidden="true">&nbsp;</div>}

                    {sequentialDisplay
                        ? <SequentialNumberReel display={sequentialDisplay} maskId={maskId} />
                        : (multiDisplayIds?.length ?? 0) > 1
                        ? <MultiNumberReel ids={multiDisplayIds.map((id: string) => maskDisplayIdentifier(id, maskId))} prevId={visiblePrevId} nextId={visibleNextId} isRolling={isRolling} showOrder={showWinnerOrder} />
                        : <NumberReel prevId={visiblePrevId} id={visibleId} nextId={visibleNextId} isRolling={isRolling} />}

                    {!sequentialDisplay && <FitText className={`text-2xl md:text-4xl font-bold text-yellow-300 neon-text-gold uppercase mt-4 min-h-12 transform transition-all duration-500 ${showName ? 'opacity-100 translate-y-[10px]' : 'opacity-0 translate-y-0'}`}>
                        {displayName}
                    </FitText>}
                </div>

                <div className="relative h-[28vh] md:h-[64vh] aspect-[500/505] max-w-[88vw] shrink-0">
                    <LuckyWheel isRolling={isRolling} logo={wheelLogo || DEFAULT_LOGO} />
                </div>
            </div>

            {showControls && (
                <div className="fixed md:absolute bottom-8 left-1/2 -translate-x-1/2 z-50">
                    <button
                        onClick={onSpin}
                        disabled={isSpinning}
                        className={`theme-spin group relative inline-flex items-center justify-center px-10 py-4 font-bold text-white transition-all duration-200 bg-gradient-to-b from-red-500 to-red-700 border border-red-300/60 rounded-full focus:outline-none shadow-[0_0_25px_rgba(255,40,40,0.7)] ${isSpinning ? 'opacity-75 cursor-not-allowed' : 'hover:scale-105 hover:shadow-[0_0_45px_rgba(255,60,60,0.9)]'}`}
                    >
                        <span className="absolute w-0 h-0 transition-all duration-500 ease-out bg-white rounded-full group-hover:w-80 group-hover:h-80 opacity-10"></span>
                        <span className="relative flex items-center gap-3 text-xl uppercase tracking-wider">
                            <i className="fa-solid fa-play"></i>
                            <span>{isSpinning ? "ĐANG QUAY..." : "QUAY"}</span>
                        </span>
                    </button>
                </div>
            )}

        </div>
    );
};

const ProjectorView = ({ offline = false, sessionId = '' }: { offline?: boolean; sessionId?: string }) => {
    const [sequentialDisplay, setSequentialDisplay] = useState<SequentialDisplay | null>(null);
    const [bgImage, setBgImage] = useState(DEFAULT_BG);
    const [bgEffects, setBgEffects] = useState<BackgroundEffects>(DEFAULT_BACKGROUND_EFFECTS);
    const [theme, setTheme] = useState(DEFAULT_THEME);
    const themeRef = useRef(theme);
    themeRef.current = theme;
    const [prize, setPrize] = useState({ name: "THÀNH VIÊN S-STUDENT", image: "" });
    const [displayId, setDisplayId] = useState("ARE YOU READY ?");
    const [multiDisplayIds, setMultiDisplayIds] = useState<string[] | null>(null);
    const [displayPrevId, setDisplayPrevId] = useState("");
    const [displayNextId, setDisplayNextId] = useState("");
    const [displayName, setDisplayName] = useState("");
    const [showName, setShowName] = useState(false);
    const [isRolling, setIsRolling] = useState(false);
    const [showTimer, setShowTimer] = useState(false);
    const [timerWidth, setTimerWidth] = useState('100%');
    const [timerTransition, setTimerTransition] = useState('none');
    const [showModal, setShowModal] = useState(false);
    const [modalData, setModalData] = useState({ id: '', name: '' });
    const [modalWinners, setModalWinners] = useState<any[]>([]);
    const [overlayState, setOverlayState] = useState('none');
    const [winners, setWinners] = useState<any[]>([]);
    const [spotlightWinners, setSpotlightWinners] = useState<any[] | null>(null);
    const [maskId, setMaskId] = useState(false);
    const [showWinnerOrder, setShowWinnerOrder] = useState(false);
    const [congratsText, setCongratsText] = useState('');
    const [wheelLogo, setWheelLogo] = useState('');
    const spinIntervalRef = useRef<any>(null);

    useEffect(() => {
        const handleCommand = (cmd: any) => {
            const { type, payload } = cmd;
            switch (type) {
                case 'SHOW_PRIZE_SCENE':
                    setOverlayState('prize');
                    if (payload) setPrize(payload);
                    break;
                case 'SHOW_WINNERS_LIST':
                    setSpotlightWinners(Array.isArray(payload) ? payload : null);
                    setOverlayState('winners');
                    break;
                case 'BACK_TO_SPIN':
                    if (spinIntervalRef.current) clearInterval(spinIntervalRef.current);
                    setIsRolling(false);
                    setSequentialDisplay(null);
                    setOverlayState('none');
                    setShowModal(false);
                    setDisplayId("ARE YOU READY ?");
                    setMultiDisplayIds(null);
                    setDisplayPrevId("");
                    setDisplayNextId("");
                    setDisplayName('');
                    setShowName(false);
                    setShowTimer(false);
                    break;
                case 'SPIN_START': {
                    if (payload?.maskId !== undefined) setMaskId(payload.maskId);
                    if (payload?.showWinnerOrder !== undefined) setShowWinnerOrder(payload.showWinnerOrder);
                    setOverlayState('none');
                    setShowModal(false);
                    setIsRolling(true);
                    setShowName(false);
                    setDisplayName('');
                    setShowTimer(true);
                    setTimerWidth('100%');
                    setTimerTransition('none');
                    const duration = payload?.duration || 10000;
                    const candidates = payload?.candidates || [];
                    const winnerCount = payload?.winnerCount || 1;
                    const sequential = Boolean(payload?.sequential && winnerCount > 1);
                    const revealed = payload?.revealed || [];
                    setSequentialDisplay(sequential ? { count: winnerCount, revealed, activeIndex: revealed.length, rollingId: candidates[0]?.id || '' } : null);
                    setMultiDisplayIds(winnerCount > 1 ? candidates.slice(0, winnerCount).map((candidate: any) => candidate.id || candidate) : null);
                    requestAnimationFrame(() => {
                        requestAnimationFrame(() => {
                            setTimerWidth('0%');
                            setTimerTransition(`width ${duration}ms linear`);
                        });
                    });

                    // Run local spin animation
                    if (spinIntervalRef.current) clearInterval(spinIntervalRef.current);
                    if (candidates.length > 0) {
                        spinIntervalRef.current = setInterval(() => {
                            if (sequential) {
                                const candidate = candidates[Math.floor(Math.random() * candidates.length)];
                                setSequentialDisplay(current => current ? { ...current, rollingId: candidate.id || candidate } : null);
                                return;
                            }
                            if (winnerCount > 1) {
                                const remaining = [...candidates];
                                const rollingWinners = Array.from({ length: winnerCount }, () => {
                                    const index = Math.floor(Math.random() * remaining.length);
                                    return remaining.splice(index, 1)[0];
                                });
                                const firstIndex = candidates.indexOf(rollingWinners[0]);
                                const lastIndex = candidates.indexOf(rollingWinners[rollingWinners.length - 1]);
                                setMultiDisplayIds(rollingWinners.map((candidate: any) => candidate?.id || candidate));
                                setDisplayPrevId(candidates[(firstIndex - 1 + candidates.length) % candidates.length]?.id || '');
                                setDisplayNextId(candidates[(lastIndex + 1) % candidates.length]?.id || '');
                                return;
                            }
                            const index = Math.floor(Math.random() * candidates.length);
                            const rc = candidates[index];
                            const prevRc = candidates[(index - 1 + candidates.length) % candidates.length];
                            const nextRc = candidates[(index + 1) % candidates.length];
                            setDisplayId(rc.id || rc);
                            setDisplayPrevId(prevRc.id || prevRc);
                            setDisplayNextId(nextRc.id || nextRc);
                        }, 50);
                    }
                    break;
                }
                case 'SPIN_REVEAL':
                    if (spinIntervalRef.current) { clearInterval(spinIntervalRef.current); spinIntervalRef.current = null; }
                    setSequentialDisplay({ count: payload.count, revealed: payload.winners, activeIndex: null, rollingId: '' });
                    setIsRolling(false);
                    setShowTimer(false);
                    confetti({ particleCount: 50, spread: 60, origin: { y: 0.6 }, colors: confettiColors(themeRef.current) });
                    break;
                case 'SPIN_STOP':
                    if (spinIntervalRef.current) { clearInterval(spinIntervalRef.current); spinIntervalRef.current = null; }
                    setIsRolling(false);
                    setMultiDisplayIds(Array.isArray(payload?.winners) ? payload.winners.map((winner: any) => winner.id || winner) : null);
                    setDisplayId(payload?.id || '');
                    setDisplayPrevId(payload?.prevId || '');
                    setDisplayNextId(payload?.nextId || '');
                    setDisplayName(payload?.name || '');
                    setShowName(Boolean(payload?.name));
                    setShowTimer(false);
                    break;
                case 'SHOW_NAME':
                    setDisplayName(payload?.name || '');
                    setShowName(true);
                    confetti({ particleCount: 100, spread: 70, origin: { y: 0.6 }, colors: confettiColors(themeRef.current) });
                    break;
                case 'SHOW_MODAL':
                    setModalData(payload || { id: '', name: '' });
                    setModalWinners(Array.isArray(payload?.winners) ? payload.winners : []);
                    setOverlayState('none');
                    setShowModal(true);
                    triggerModalConfetti(themeRef.current);
                    break;
                case 'CLOSE_MODAL':
                    setShowModal(false);
                    break;
                case 'RESET':
                    if (spinIntervalRef.current) { clearInterval(spinIntervalRef.current); spinIntervalRef.current = null; }
                    setOverlayState('none');
                    setSequentialDisplay(null);
                    setIsRolling(false);
                    setDisplayId("ARE YOU READY ?");
                    setMultiDisplayIds(null);
                    setDisplayPrevId("");
                    setDisplayNextId("");
                    setDisplayName('');
                    setShowName(false);
                    setShowTimer(false);
                    setShowModal(false);
                    break;
            }
        };

        if (offline) {
            const state = loadOfflineState();
            setBgImage(state.bgImage);
            setTheme(safeTheme(state.theme));
            setBgEffects(normalizeBackgroundEffects(state.bgEffects));
            setPrize(state.prize);
            setWinners(state.winners);
            setMaskId(state.maskId);
            setShowWinnerOrder(state.numberMultiWinners);
            setCongratsText(state.congratsText || '');
            setWheelLogo(state.wheelLogo || '');
            const unsubscribe = subscribeOffline((message) => {
                if (message.type === 'state') {
                    const data = message.payload;
                    if (data.bgImage !== undefined) setBgImage(data.bgImage);
                    if (data.theme !== undefined) setTheme(safeTheme(data.theme));
                if (data.bgEffects !== undefined) setBgEffects(previous => { const next = normalizeBackgroundEffects(data.bgEffects); return sameBackgroundEffects(previous, next) ? previous : next; });
                    if (data.prize !== undefined) setPrize(data.prize);
                    if (data.winners !== undefined) setWinners(data.winners);
                    if (data.maskId !== undefined) setMaskId(data.maskId);
                    if (data.numberMultiWinners !== undefined) setShowWinnerOrder(data.numberMultiWinners);
                    if (data.congratsText !== undefined) setCongratsText(data.congratsText);
                    if (data.wheelLogo !== undefined) setWheelLogo(data.wheelLogo);
                }
                if (message.type === 'command') handleCommand(message.payload);
            });
            return () => { unsubscribe(); clearInterval(spinIntervalRef.current); };
        }

        setActiveSession(sessionId);
        let active = true;
        joinSession(sessionId).then(exists => {
            if (!active || !exists) return;
            onStateChange((data) => {
                if (data.bgImage !== undefined) setBgImage(data.bgImage);
                if (data.theme !== undefined) setTheme(safeTheme(data.theme));
                setBgEffects(previous => { const next = normalizeBackgroundEffects(data.bgEffects); return sameBackgroundEffects(previous, next) ? previous : next; });
                if (data.prize !== undefined) setPrize(data.prize);
                if (data.maskId !== undefined) setMaskId(data.maskId);
                if (data.numberMultiWinners !== undefined) setShowWinnerOrder(data.numberMultiWinners);
                if (data.congratsText !== undefined) setCongratsText(data.congratsText);
                if (data.wheelLogo !== undefined) setWheelLogo(data.wheelLogo);
            });
            onWinnersChange((w) => setWinners(w));
            onCommandChange(handleCommand);
        }).catch(() => undefined);

        return () => { active = false; detachListeners(); clearInterval(spinIntervalRef.current); };
    }, [offline, sessionId]);

    useEffect(() => {
        if (new URLSearchParams(window.location.search).get('fullscreen') !== 'true') return;
        document.documentElement.requestFullscreen?.().catch(() => undefined);
    }, []);

    return (
        <div className="theme-bg theme-surface relative w-screen h-screen overflow-hidden bg-cover bg-center flex items-center justify-center" style={{ ...themeStyle(theme, bgImage), ...backgroundEffectStyle(bgEffects) }}>
            <div className="absolute inset-0 bg-cover bg-center pointer-events-none mix-blend-screen" style={{ backgroundImage: "url('/particles.png')" }}></div>
            {overlayState === 'none' && (
                <Stage
                    displayId={displayId}
                    displayPrevId={displayPrevId}
                    displayNextId={displayNextId}
                    displayName={displayName}
                    showName={showName}
                    isRolling={isRolling}
                    showControls={false}
                    showModal={showModal}
                    maskId={maskId}
                    multiDisplayIds={multiDisplayIds}
                    showWinnerOrder={showWinnerOrder}
                    sequentialDisplay={sequentialDisplay}
                    wheelLogo={wheelLogo}
                />
            )}

            {overlayState === 'prize' && (
                <div className="theme-bg fixed inset-0 z-[9999] flex flex-col items-center justify-center animate-fade-in" style={themeStyle(theme, DEFAULT_BG)}>
                    <div className="absolute inset-0 bg-cover bg-center pointer-events-none mix-blend-screen" style={{ backgroundImage: "url('/particles.png')" }}></div>
                    <div className="relative w-[50vh] h-[50vh] mb-10">
                        <div className="absolute inset-0 bg-red-500 rounded-full filter blur-3xl opacity-30"></div>
                        <img src={prize.image} className="w-full h-full object-contain relative z-10 drop-shadow-2xl animate-zoom-in prize-pulse" alt="Prize" />
                    </div>
                    <div className="bg-black/40 backdrop-blur-xl border border-red-500/50 shadow-[0_0_40px_rgba(255,40,40,0.4)] rounded-[30px] px-20 py-10 text-center animate-fade-up">
                        <div className="text-xl font-bold text-red-100/80 uppercase tracking-[0.3em] mb-2">Đang quay giải thưởng</div>
                        <FitText className="text-5xl text-yellow-300 font-extrabold uppercase neon-text-gold">{prize.name}</FitText>
                    </div>
                </div>
            )}

            {overlayState === 'winners' && (
                <div className="theme-bg fixed inset-0 bg-cover bg-center backdrop-blur-xl z-[9999] flex flex-col items-center p-10 animate-fade-in" style={themeStyle(theme, bgImage)}>
                    <div className="absolute inset-0 bg-cover bg-center pointer-events-none mix-blend-screen" style={{ backgroundImage: "url('/particles.png')" }}></div>
                    <h1 className="text-4xl md:text-5xl font-extrabold text-yellow-300 neon-text-gold uppercase mb-16 flex items-center gap-4 bg-black/40 border border-red-500/50 px-8 py-4 rounded-full shadow-[0_0_30px_rgba(255,40,40,0.4)]">
                        <i className="fa-solid fa-list"></i> XIN CHÚC MỪNG
                    </h1>
                    <div className="w-full max-w-5xl flex-grow overflow-y-auto pr-4">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-20">
                            {(spotlightWinners ?? winners).length === 0 ? (
                                <div className="text-center text-red-100/70 italic py-10 w-full col-span-2 bg-black/30 border border-red-500/30 rounded-xl">Chưa có ai trúng thưởng</div>
                            ) : (
                                (spotlightWinners ?? winners).map((w, index) => (
                                    <div key={index} className="flex items-center gap-4 bg-black/40 backdrop-blur-sm p-4 rounded-xl border border-red-500/30 shadow-[0_0_15px_rgba(255,40,40,0.15)] animate-fade-up" style={{ animationDelay: `${index * 0.1}s` }}>
                                        <div className="text-xl font-bold text-red-300/60">#{(spotlightWinners ?? winners).length - index}</div>
                                        {w.prizeImage && <div className="w-12 h-12 bg-white/95 p-1 rounded-lg border border-red-400/40">
                                            <img src={w.prizeImage} className="w-full h-full object-contain" alt="Prize" />
                                        </div>}
                                        <div className="flex-grow">
                                            <div className="text-xs font-bold text-yellow-400 uppercase">{w.prizeName}</div>
                                            <div className="text-lg font-bold text-white uppercase">{w.name || "Ẩn danh"}</div>
                                            <div className="text-sm text-red-300 font-mono">{maskId ? maskIdentifier(w.id) : w.id}</div>
                                        </div>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Winner Modal */}
            <div className={`theme-bg fixed inset-0 z-[60] flex items-center justify-center transition-opacity duration-500 bg-cover bg-center ${showModal ? 'opacity-100' : 'opacity-0 pointer-events-none'}`} style={themeStyle(theme, bgImage)}>
                <div className="absolute inset-0 bg-cover bg-center pointer-events-none mix-blend-screen" style={{ backgroundImage: "url('/particles.png')" }}></div>
                <div className={`relative z-10 -translate-y-5 p-8 max-w-6xl w-[90%] max-h-[90vh] overflow-y-auto text-center transform transition-transform duration-500 ${showModal ? 'scale-100' : 'scale-75'}`}>
                    <div className={`flex flex-col items-center justify-center ${modalWinners.length > 1 ? 'gap-2' : 'gap-6'}`}>
                        <div className="text-[2.44rem] md:text-[4.06rem] font-bold text-white uppercase tracking-[0.2em] display-text animate-fade-down">
                            Xin chúc mừng
                        </div>
                        <FitText className={`font-extrabold text-white uppercase display-text animate-fade-down ${modalWinners.length > 1 ? 'text-[1.95rem] md:text-[3.25rem] mb-1' : 'text-[3.25rem] md:text-[4.88rem] mb-4'}`}>
                            {modalWinners.length > 1 || prize.name === DEFAULT_CONGRATS ? (congratsText.trim() || DEFAULT_CONGRATS) : prize.name}
                        </FitText>
                        {(modalWinners.length > 1 ? modalWinners : [modalData]).map((winner, index) => (
                            <div key={index} className={`w-full ${showWinnerOrder && modalWinners.length > 1 ? 'grid grid-cols-[45px_minmax(0,1fr)] items-center gap-x-4' : 'flex flex-col items-center'}`}>
                                {showWinnerOrder && modalWinners.length > 1 && <span className="display-text row-span-2 inline-flex h-[45px] w-[45px] items-center justify-center rounded-full border-[3px] border-white text-[1.3125rem] font-bold leading-none text-white">{String(index + 1).padStart(2, '0')}</span>}
                                <FitText className={`font-extrabold text-yellow-300 neon-text-gold uppercase leading-tight ${modalWinners.length > 1 ? 'text-2xl md:text-4xl my-0' : 'text-4xl md:text-6xl lg:text-7xl my-2'}`}>{winner.name || '(Không có tên)'}</FitText>
                                <FitText className={`font-bold text-white font-sans tracking-widest display-text ${modalWinners.length > 1 ? 'text-xl md:text-3xl' : 'text-3xl md:text-5xl'}`}>{maskId ? maskIdentifier(winner.id) : winner.id}</FitText>
                                {showWinnerOrder && modalWinners.length > 1 && index < modalWinners.length - 1 && <div className="col-span-2 mt-3 w-full border-t border-white/50 shadow-[0_0_8px_rgba(255,255,255,0.55)]" />}
                            </div>
                        ))}
                    </div>
                </div>
            </div>

        </div>
    );
};

const ControlView = ({ offline = false, sessionId = '' }: { offline?: boolean; sessionId?: string }) => {
    const [sequentialMode, setSequentialMode] = useState(false);
    const [sequentialDisplay, setSequentialDisplay] = useState<SequentialDisplay | null>(null);
    const cancelDrawRef = useRef<(() => void) | null>(null);

    const larkProxyUrl = 'https://luckydraw-vhws.eventnpi2026.workers.dev';
    const [activeTab, setActiveTab] = useState('settings');
    const [prize, setPrize] = useState({ name: "THÀNH VIÊN S-STUDENT", image: "" });
    const [winners, setWinners] = useState<any[]>([]);
    const [logs, setLogs] = useState<any[]>([]);
    const [isSpinning, setIsSpinning] = useState(false);
    const [maskId, setMaskId] = useState(false);
    const [showWinnerOrder, setShowWinnerOrder] = useState(false);
    const [removeWinner, setRemoveWinner] = useState(true);
    const [congratsText, setCongratsText] = useState('');
    const [wheelLogo, setWheelLogo] = useState('');
    const [winnerCount, setWinnerCount] = useState(1);
    const [spinDuration, setSpinDuration] = useState(10);
    const [bgImage, setBgImage] = useState(DEFAULT_BG);
    const [bgEffects, setBgEffects] = useState<BackgroundEffects>(DEFAULT_BACKGROUND_EFFECTS);
    const [bgEffectsDraft, setBgEffectsDraft] = useState<BackgroundEffects>(DEFAULT_BACKGROUND_EFFECTS);
    const [effectsSaving, setEffectsSaving] = useState(false);
    const [effectsSaved, setEffectsSaved] = useState(false);
    const [effectsError, setEffectsError] = useState('');
    const effectsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => setBgEffectsDraft(bgEffects), [bgEffects]);
    useEffect(() => () => { if (effectsTimer.current) clearTimeout(effectsTimer.current); }, []);
    const [theme, setTheme] = useState(DEFAULT_THEME);
    const [themeDraft, setThemeDraft] = useState(DEFAULT_THEME);
    const [themeError, setThemeError] = useState('');
    const [themeSaved, setThemeSaved] = useState(false);
    const [themeSaving, setThemeSaving] = useState(false);
    const themeSavedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => { if (themeSavedTimer.current) clearTimeout(themeSavedTimer.current); }, []);
    const [bgError, setBgError] = useState('');
    useEffect(() => setThemeDraft(theme), [theme]);
    const themeRef = useRef(theme);
    themeRef.current = theme;
    const [customSound, setCustomSound] = useState<string | null>(null);
    const [soundName, setSoundName] = useState('Chọn file MP3/WAV...');
    const [inputText, setInputText] = useState('');
    const [inputIds, setInputIds] = useState('');
    const [inputNames, setInputNames] = useState('');
    const [showDataTable, setShowDataTable] = useState(false);
    const [currentPage, setCurrentPage] = useState(1);
    const [showDuplicateOnly, setShowDuplicateOnly] = useState(false);
    const [navExpanded, setNavExpanded] = useState(false);
    const [larkAccessKey, setLarkAccessKey] = useState('');
    const [larkIdField, setLarkIdField] = useState<'phone' | 'studentId'>('studentId');
    const [larkLoading, setLarkLoading] = useState(false);
    const [larkError, setLarkError] = useState('');
    const [larkPendingData, setLarkPendingData] = useState('');
    const [larkLoadedConfig, setLarkLoadedConfig] = useState('');
    const [larkConfirmed, setLarkConfirmed] = useState(false);

    const [displayId, setDisplayId] = useState("ARE YOU READY ?");
    const [multiDisplayIds, setMultiDisplayIds] = useState<string[] | null>(null);
    const [displayPrevId, setDisplayPrevId] = useState("");
    const [displayNextId, setDisplayNextId] = useState("");
    const [displayName, setDisplayName] = useState("");
    const [showName, setShowName] = useState(false);
    const [isRolling, setIsRolling] = useState(false);
    const [showTimer, setShowTimer] = useState(false);
    const [timerWidth, setTimerWidth] = useState('100%');
    const [timerTransition, setTimerTransition] = useState('none');

    const [showModal, setShowModal] = useState(false);
    const [modalData, setModalData] = useState({ id: '', name: '' });
    const [modalWinners, setModalWinners] = useState<any[]>([]);

    const audioRef = useRef(new Audio());
    const audioCtxRef = useRef<AudioContext | null>(null);
    const spinIntervalRef = useRef<any>(null);
    const navCollapseTimerRef = useRef<number | null>(null);

    useEffect(() => () => {
        cancelDrawRef.current?.();
        clearInterval(spinIntervalRef.current);
        audioRef.current.pause();
    }, [offline, sessionId]);

    const syncImportData = (text: string) => {
        const columns = splitCandidateColumns(text);
        setInputText(text);
        setInputIds(columns.ids);
        setInputNames(columns.names);
    };

    useEffect(() => {
        if (offline) {
            const state = loadOfflineState();
            setWinners(state.winners);
            syncImportData(hasOfflineState() ? state.candidates : '');
            setBgImage(state.bgImage || DEFAULT_BG);
            setTheme(safeTheme(state.theme));
            setBgEffects(normalizeBackgroundEffects(state.bgEffects));
            setPrize(state.prize);
            setRemoveWinner(state.removeWinner);
            setMaskId(state.maskId);
            setShowWinnerOrder(state.numberMultiWinners);
            setSequentialMode(state.sequentialMultiWinners);
            setCongratsText(state.congratsText || '');
            setWheelLogo(state.wheelLogo || '');
            return subscribeOffline((message) => {
                if (message.type !== 'state') return;
                const data = message.payload;
                if (data.winners !== undefined) setWinners(data.winners);
                if (data.candidates !== undefined) syncImportData(data.candidates);
                if (data.bgImage !== undefined) setBgImage(data.bgImage);
                if (data.theme !== undefined) setTheme(safeTheme(data.theme));
                if (data.bgEffects !== undefined) setBgEffects(previous => { const next = normalizeBackgroundEffects(data.bgEffects); return sameBackgroundEffects(previous, next) ? previous : next; });
                if (data.prize !== undefined) setPrize(data.prize);
                if (data.removeWinner !== undefined) setRemoveWinner(data.removeWinner);
                if (data.maskId !== undefined) setMaskId(data.maskId);
                if (data.numberMultiWinners !== undefined) setShowWinnerOrder(data.numberMultiWinners);
                if (data.sequentialMultiWinners !== undefined) setSequentialMode(data.sequentialMultiWinners);
                if (data.congratsText !== undefined) setCongratsText(data.congratsText);
                if (data.wheelLogo !== undefined) setWheelLogo(data.wheelLogo);
            });
        }

        setActiveSession(sessionId);
        let active = true;
        joinSession(sessionId).then(exists => {
            if (!active || !exists) return;
            onWinnersChange((w) => setWinners(w));
            onStateChange((data) => {
                setTheme(safeTheme(data.theme));
                setBgEffects(previous => { const next = normalizeBackgroundEffects(data.bgEffects); return sameBackgroundEffects(previous, next) ? previous : next; });
                setBgImage(data.bgImage || DEFAULT_BG);
                if (data.maskId !== undefined) setMaskId(data.maskId);
                if (data.numberMultiWinners !== undefined) setShowWinnerOrder(data.numberMultiWinners);
                if (data.sequentialMultiWinners !== undefined) setSequentialMode(data.sequentialMultiWinners);
                if (data.congratsText !== undefined) setCongratsText(data.congratsText);
                if (data.wheelLogo !== undefined) setWheelLogo(data.wheelLogo);
            });
        }).catch(() => undefined);
        return () => { active = false; detachListeners(); };
    }, [offline, sessionId]);

    const appCommand = (type: string, payload: any = null) => offline ? sendOfflineCommand(type, payload) : sendCommand(type, payload);
    const saveAppWinners = (next: any[]) => offline ? updateOfflineState({ winners: next }) : saveWinners(next);
    const saveAppCandidates = (text: string) => offline ? updateOfflineState({ candidates: text }) : saveCandidates(text);
    const updateImportColumns = (ids: string, names: string) => {
        const next = combineCandidateColumns(ids, names);
        syncImportData(next);
        if (larkPendingData) setLarkConfirmed(false);
        if (offline) updateOfflineState({ candidates: next });
    };

    const refreshLarkCandidates = async () => {
        let endpoint: URL;
        try {
            endpoint = new URL(larkProxyUrl);
            if (endpoint.protocol !== 'https:') throw new Error();
        } catch {
            setLarkError('Nhập link HTTPS hợp lệ của Cloudflare proxy.');
            return;
        }
        if (!sessionId.trim()) {
            setLarkError('Không tìm thấy mã phiên để đối chiếu workshop.');
            return;
        }
        if (!larkAccessKey.trim()) {
            setLarkError('Nhập khóa truy cập do người quản lý proxy cung cấp.');
            return;
        }
        endpoint.searchParams.set('workshopId', sessionId.trim());
        setLarkLoading(true);
        setLarkError('');
        setLarkConfirmed(false);
        setShowDuplicateOnly(false);
        try {
            const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${larkAccessKey.trim()}` } });
            if (!response.ok) throw new Error(`Proxy trả về lỗi ${response.status}.`);
            const payload = await response.json();
            if (payload.workshopId && String(payload.workshopId) !== sessionId.trim()) throw new Error('Mã workshop trả về không khớp mã phiên.');
            if (!Array.isArray(payload.records)) throw new Error('Proxy cần trả về mảng records.');
            const rows = payload.records.map((record: any) => ({
                id: String(larkIdField === 'phone' ? record.phone ?? '' : record.studentId ?? '').trim(),
                name: String(record.name ?? '').trim(),
            }));
            const missing = rows.filter((row: { id: string }) => !row.id).length;
            if (!rows.length) throw new Error('Workshop chưa có người tham gia.');
            if (missing) throw new Error(`Dữ liệu có ${missing} ID trống. Hãy bổ sung ID trên Lark rồi tải lại.`);
            const text = serializeCandidates(rows);
            setLarkPendingData(text);
            setLarkLoadedConfig(JSON.stringify([endpoint.origin + endpoint.pathname, endpoint.search, sessionId.trim(), larkIdField, larkAccessKey.trim()]));
            syncImportData(text);
            setShowDataTable(true);
            setCurrentPage(1);
        } catch (error) {
            setLarkError(error instanceof Error ? error.message : 'Không thể tải dữ liệu từ Lark.');
        } finally {
            setLarkLoading(false);
        }
    };

    const confirmLarkCandidates = () => {
        let currentConfig = '';
        try {
            const endpoint = new URL(larkProxyUrl);
            endpoint.searchParams.set('workshopId', sessionId.trim());
            currentConfig = JSON.stringify([endpoint.origin + endpoint.pathname, endpoint.search, sessionId.trim(), larkIdField, larkAccessKey.trim()]);
        } catch { /* Invalid proxy URL keeps the imported data unconfirmed. */ }
        if (!larkPendingData || larkLoadedConfig !== currentConfig) {
            setLarkError('Danh sách đã thay đổi. Hãy tải lại từ Lark để xác nhận.');
            setLarkConfirmed(false);
            return;
        }
        setLarkConfirmed(true);
        setLarkError('');
        setLarkPendingData(inputText);
        saveAppCandidates(inputText);
        addLog('LARK_IMPORT_CONFIRMED', `Đã xác nhận ${parseCandidates(inputText).length} người cho workshop ${sessionId}.`);
    };

    useEffect(() => {
        if (customSound) {
            audioRef.current.src = customSound;
        } else {
            audioRef.current = new Audio();
        }
    }, [customSound]);

    useEffect(() => () => {
        if (navCollapseTimerRef.current !== null) window.clearTimeout(navCollapseTimerRef.current);
    }, []);

    const addLog = (action: string, detail: string) => {
        const time = new Date().toLocaleString('vi-VN');
        setLogs(prev => [...prev, { time, action, detail }]);
    };

    const initAudio = () => {
        if (!audioCtxRef.current) {
            audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
        }
    };

    const playTickSound = () => {
        if (customSound) return;
        if (!audioCtxRef.current) return;
        const oscillator = audioCtxRef.current.createOscillator();
        const gainNode = audioCtxRef.current.createGain();
        oscillator.type = 'square';
        oscillator.frequency.value = 150 + Math.random() * 50;
        gainNode.gain.value = 0.05;
        oscillator.connect(gainNode);
        gainNode.connect(audioCtxRef.current.destination);
        oscillator.start();
        oscillator.stop(audioCtxRef.current.currentTime + 0.05);
    };

    const playWinSound = () => {
        if (!audioCtxRef.current) return;
        [440, 554, 659, 880].forEach((freq, i) => {
            const osc = audioCtxRef.current.createOscillator();
            const gain = audioCtxRef.current.createGain();
            osc.type = 'triangle';
            osc.frequency.value = freq;
            gain.gain.value = 0.1;
            gain.gain.exponentialRampToValueAtTime(0.00001, audioCtxRef.current.currentTime + 2.5);
            osc.connect(gain);
            gain.connect(audioCtxRef.current.destination);
            osc.start(audioCtxRef.current.currentTime + (i * 0.1));
            osc.stop(audioCtxRef.current.currentTime + 2.5);
        });
    };

    const startAutoSpin = () => {
        initAudio();
        const parsedCandidates = parseCandidates(inputText);
        const currentLarkConfig = (() => {
            try { const url = new URL(larkProxyUrl); url.searchParams.set('workshopId', sessionId.trim()); return JSON.stringify([url.origin + url.pathname, url.search, sessionId.trim(), larkIdField, larkAccessKey.trim()]); }
            catch { return ''; }
        })();
        if (larkPendingData && (!larkConfirmed || larkLoadedConfig !== currentLarkConfig)) {
            alert('Hãy tải lại và xác nhận danh sách Lark trước khi quay.');
            setActiveTab('settings');
            return;
        }
        const previousWinnerIds = new Set(winners.map(winner => String(winner.id || '').trim().toLowerCase()));
        const seenCandidateIds = new Set<string>();
        const eligibleCandidates = larkConfirmed
            ? parsedCandidates.filter(candidate => {
                const id = String(candidate.id || '').trim().toLowerCase();
                if (previousWinnerIds.has(id) || seenCandidateIds.has(id)) return false;
                seenCandidateIds.add(id);
                return true;
            })
            : parsedCandidates;
        const count = winnerCount;
        if (eligibleCandidates.length === 0) {
            alert("Vui lòng nhập danh sách!");
            setActiveTab('settings');
            return;
        }
        if (count > eligibleCandidates.length) {
            alert(`Số người cần chọn không được vượt quá ${eligibleCandidates.length}.`);
            setActiveTab('settings');
            return;
        }
        if (isSpinning) return;

        setIsSpinning(true);
        addLog("SPIN_START", count > 1 ? `Chọn ${count} người từ ${eligibleCandidates.length} ứng viên.` : `Bắt đầu quay giải: ${prize.name}. SL tham gia: ${eligibleCandidates.length}`);

        cancelDrawRef.current?.();
        setSequentialDisplay(null);
        if (sequentialMode && count > 1) {
            let previousWinners = [...winners];
            setShowModal(false);
            setShowName(false);
            setDisplayName('');
            setMultiDisplayIds(null);
            cancelDrawRef.current = runSequentialDraw({
                candidates: eligibleCandidates,
                count,
                duration: spinDuration * 1000,
                onStart: (remaining, revealed) => {
                    setSequentialDisplay({ count, revealed, activeIndex: revealed.length, rollingId: remaining[0].id });
                    setIsRolling(true);
                    setShowTimer(true);
                    setTimerWidth('100%');
                    setTimerTransition('none');
                    requestAnimationFrame(() => requestAnimationFrame(() => {
                        setTimerWidth('0%');
                        setTimerTransition(`width ${spinDuration * 1000}ms linear`);
                    }));
                    if (customSound && audioRef.current) {
                        audioRef.current.currentTime = 0;
                        audioRef.current.play().catch(e => console.warn(e));
                    }
                    appCommand('SPIN_START', { duration: spinDuration * 1000, candidates: remaining, maskId, winnerCount: count, sequential: true, revealed });
                    clearInterval(spinIntervalRef.current);
                    let tick = 0;
                    spinIntervalRef.current = setInterval(() => {
                        const candidate = remaining[Math.floor(Math.random() * remaining.length)];
                        setSequentialDisplay(current => current ? { ...current, rollingId: candidate.id } : null);
                        if (tick++ % 4 === 0) playTickSound();
                    }, 50);
                },
                onReveal: (selected, complete) => {
                    previousWinners = finishSpin(eligibleCandidates, count, { selected, complete, previousWinners });
                },
            });
            return;
        }

        if (customSound && audioRef.current) {
            audioRef.current.currentTime = 0;
            audioRef.current.play().catch(e => console.warn(e));
        }

        setIsRolling(true);
        setMultiDisplayIds(count > 1 ? eligibleCandidates.slice(0, count).map(candidate => candidate.id) : null);
        setShowName(false);
        setDisplayName("");
        setShowTimer(true);
        setTimerWidth('100%');
        setTimerTransition('none');
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                setTimerWidth('0%');
                setTimerTransition(`width ${spinDuration * 1000}ms linear`);
            });
        });
        setShowModal(false);

        // Send the spin command through the active sync channel.
        const duration = spinDuration * 1000;
        appCommand('SPIN_START', { duration, candidates: eligibleCandidates, maskId, winnerCount: count, showWinnerOrder });

        if (spinIntervalRef.current) clearInterval(spinIntervalRef.current);
        let counter = 0;
        spinIntervalRef.current = setInterval(() => {
            if (count > 1) {
                const remaining = [...eligibleCandidates];
                const rollingWinners = Array.from({ length: count }, () => remaining.splice(Math.floor(Math.random() * remaining.length), 1)[0]);
                const firstIndex = eligibleCandidates.indexOf(rollingWinners[0]);
                const lastIndex = eligibleCandidates.indexOf(rollingWinners[rollingWinners.length - 1]);
                setMultiDisplayIds(rollingWinners.map(candidate => candidate.id));
                setDisplayPrevId(eligibleCandidates[(firstIndex - 1 + eligibleCandidates.length) % eligibleCandidates.length].id);
                setDisplayNextId(eligibleCandidates[(lastIndex + 1) % eligibleCandidates.length].id);
                if (counter % 4 === 0) playTickSound();
                counter++;
                return;
            }
            const index = Math.floor(Math.random() * eligibleCandidates.length);
            const randomCandidate = eligibleCandidates[index];
            const prevCandidate = eligibleCandidates[(index - 1 + eligibleCandidates.length) % eligibleCandidates.length];
            const nextCandidate = eligibleCandidates[(index + 1) % eligibleCandidates.length];
            setDisplayId(randomCandidate.id);
            setDisplayPrevId(prevCandidate.id);
            setDisplayNextId(nextCandidate.id);
            if (counter % 4 === 0) playTickSound();
            counter++;
        }, 50);

        const stopTimer = setTimeout(() => {
            if (spinIntervalRef.current) {
                clearInterval(spinIntervalRef.current);
                spinIntervalRef.current = null;
            }
            finishSpin(eligibleCandidates, count);
        }, duration);
        cancelDrawRef.current = () => {
            clearTimeout(stopTimer);
            clearInterval(spinIntervalRef.current);
        };
    };

    const finishSpin = (parsedCandidates: any[], count: number, sequential?: { selected: DrawCandidate[]; previousWinners: any[]; complete: boolean }) => {
        setIsRolling(false);
        setShowTimer(false);

        if (spinIntervalRef.current) {
            clearInterval(spinIntervalRef.current);
            spinIntervalRef.current = null;
        }

        if (customSound && audioRef.current) {
            audioRef.current.pause();
            audioRef.current.currentTime = 0;
        }

        const remaining = [...parsedCandidates];
        const selected = sequential?.selected ?? Array.from({ length: count }, () => remaining.splice(Math.floor(Math.random() * remaining.length), 1)[0]);
        const resultName = count === 1 ? prize.name : 'Quay nhiều người';
        const resultImage = count === 1 ? prize.image : '';
        const winnerRecords = (sequential ? selected.slice(-1) : selected).map(winner => ({ ...winner, prizeName: resultName, prizeImage: resultImage, timestamp: new Date() }));
        setMultiDisplayIds(count > 1 ? selected.map(winner => winner.id) : null);
        const newWinners = [...winnerRecords, ...(sequential?.previousWinners ?? winners)];
        setWinners(newWinners);
        saveAppWinners(newWinners);

        addLog("WINNER_FOUND", `${selected.length} người được chọn trong lượt quay.`);

        const winner = selected[0];
        const winnerIndex = parsedCandidates.indexOf(winner);
        const lastWinnerIndex = parsedCandidates.indexOf(selected[selected.length - 1]);
        const prevId = parsedCandidates[(winnerIndex - 1 + parsedCandidates.length) % parsedCandidates.length].id;
        const nextId = parsedCandidates[(lastWinnerIndex + 1) % parsedCandidates.length].id;
        setDisplayId(winner.id);
        setDisplayPrevId(prevId);
        setDisplayNextId(nextId);
        if (sequential) {
            setSequentialDisplay({ count, revealed: selected, activeIndex: null, rollingId: '' });
            appCommand('SPIN_REVEAL', { count, winners: selected, complete: sequential.complete });
            playWinSound();
            confetti({ particleCount: 50, spread: 60, origin: { y: 0.6 }, colors: confettiColors(themeRef.current) });
        } else {
            appCommand('SPIN_STOP', { id: winner.id, prevId, nextId, ...(count === 1 ? { name: winner.name || '(Không có tên)' } : { winners: selected }) });
        }

        if (count === 1) {
            const name = winner.name || "(Không có tên)";
            setDisplayName(name);
            setShowName(true);
            playWinSound();
            confetti({ particleCount: 100, spread: 70, origin: { y: 0.6 }, colors: confettiColors(themeRef.current) });
            setModalData({ id: winner.id, name });
            setModalWinners([]);
            setShowModal(true);
            triggerModalConfetti(themeRef.current);
            appCommand('SHOW_MODAL', { id: winner.id, name });
        } else if (!sequential) {
            setDisplayName("");
            setShowName(false);
            setModalData({ id: '', name: '' });
            setModalWinners(selected);
            setShowModal(true);
            triggerModalConfetti(themeRef.current);
            appCommand('SHOW_MODAL', { winners: selected });
        }

        if (removeWinner) {
            const selectedIds = new Set(selected.map(winner => String(winner.id || '').trim().toLowerCase()));
            const newCandidates = parsedCandidates.filter(candidate => larkConfirmed
                ? !selectedIds.has(String(candidate.id || '').trim().toLowerCase())
                : !selected.includes(candidate));
            const newText = serializeCandidates(newCandidates);
            syncImportData(newText);
            if (larkConfirmed) setLarkPendingData(newText);
            saveAppCandidates(newText);
            addLog("REMOVE_CANDIDATE", `Đã loại ${selected.length} người trúng khỏi danh sách.`);
        }

        if (!sequential || sequential.complete) setIsSpinning(false);
        return newWinners;
    };

    const handleReset = () => {
        cancelDrawRef.current?.();
        cancelDrawRef.current = null;
        clearInterval(spinIntervalRef.current);
        audioRef.current.pause();
        setIsSpinning(false);
        setIsRolling(false);
        setShowTimer(false);
        setSequentialDisplay(null);
        setDisplayId("ARE YOU READY ?");
        setMultiDisplayIds(null);
        setDisplayPrevId("");
        setDisplayNextId("");
        setDisplayName('');
        setShowName(false);
        setShowModal(false);
        appCommand('RESET');
        addLog("RESET", "Reset màn hình hiển thị.");
    };

    const handleCloseModal = () => {
        setShowModal(false);
        appCommand('CLOSE_MODAL');
        setTimeout(() => {
            setDisplayId("ARE YOU READY ?");
            setMultiDisplayIds(null);
            setDisplayPrevId("");
            setDisplayNextId("");
            setDisplayName('');
            setShowName(false);
            appCommand('RESET');
        }, 300);
    };

    const saveTheme = async (color: string) => {
        if (themeSaving) return;
        if (themeSavedTimer.current) clearTimeout(themeSavedTimer.current);
        setThemeError('');
        setThemeSaved(false);
        setThemeSaving(true);
        try {
            if (offline) {
                updateOfflineState({ theme: color });
                if (loadOfflineState().theme !== color) throw new Error('Could not save theme');
            } else await updateStateField('theme', color);
            setTheme(color);
            setThemeDraft(color);
            setThemeSaved(true);
            themeSavedTimer.current = setTimeout(() => setThemeSaved(false), 2500);
        } catch {
            setThemeError('Không thể lưu màu giao diện.');
        } finally {
            setThemeSaving(false);
        }
    };

    const saveBackgroundEffects = async (value: BackgroundEffects) => {
        if (effectsSaving) return;
        if (effectsTimer.current) clearTimeout(effectsTimer.current);
        setEffectsSaved(false);
        setEffectsError('');
        setEffectsSaving(true);
        const next = normalizeBackgroundEffects(value);
        try {
            if (offline) {
                updateOfflineState({ bgEffects: next });
                if (!sameBackgroundEffects(normalizeBackgroundEffects(loadOfflineState().bgEffects), next)) throw new Error('Could not save background effects');
            } else await updateStateField('bgEffects', next);
            setBgEffects(previous => sameBackgroundEffects(previous, next) ? previous : next);
            setBgEffectsDraft(next);
            setEffectsSaved(true);
            effectsTimer.current = setTimeout(() => setEffectsSaved(false), 2500);
        } catch {
            setEffectsError('Không thể lưu hiệu ứng ảnh nền.');
        } finally {
            setEffectsSaving(false);
        }
    };

    const resetBackground = async () => {
        setBgError('');
        try {
            if (offline) updateOfflineState({ bgImage: DEFAULT_BG });
            else await updateStateField('bgImage', DEFAULT_BG);
            setBgImage(DEFAULT_BG);
            const input = document.getElementById('bgInput') as HTMLInputElement | null;
            if (input) input.value = '';
        } catch {
            setBgError('Không thể khôi phục ảnh nền.');
        }
    };

    const handleBgUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            const reader = new FileReader();
            reader.onload = (ev) => {
                const url = `url(${ev.target?.result})`;
                setBgImage(url);
                if (offline) updateOfflineState({ bgImage: url });
                else updateStateField('bgImage', url);
            };
            reader.readAsDataURL(e.target.files[0]);
        }
    };

    const saveDisplayField = (field: 'congratsText' | 'wheelLogo', value: string) => {
        if (field === 'congratsText') setCongratsText(value); else setWheelLogo(value);
        if (offline) updateOfflineState({ [field]: value });
        else updateStateField(field, value);
    };

    const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
            const img = new Image();
            img.onload = () => {
                const max = 256;
                const scale = Math.min(1, max / Math.max(img.width, img.height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.max(1, Math.round(img.width * scale));
                canvas.height = Math.max(1, Math.round(img.height * scale));
                canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
                saveDisplayField('wheelLogo', canvas.toDataURL('image/png'));
            };
            img.src = String(ev.target?.result);
        };
        reader.readAsDataURL(file);
    };

    const handleSoundUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            const file = e.target.files[0];
            const reader = new FileReader();
            reader.onload = (ev) => {
                const audioSrc = ev.target?.result as string;
                setCustomSound(audioSrc);
                setSoundName(file.name);
                addLog("SOUND_UPDATE", `Đã tải nhạc nền: ${file.name}`);
            };
            reader.readAsDataURL(file);
        }
    };

    const clearSound = () => {
        if (!audioRef.current.paused) {
            audioRef.current.pause();
            audioRef.current.currentTime = 0;
        }
        setCustomSound(null);
        setSoundName('Chọn file MP3/WAV...');
        addLog("SOUND_CLEAR", "Đã xóa nhạc tùy chỉnh.");
    };

    const testSound = () => {
        if (!customSound) { alert("Chưa chọn file nhạc!"); return; }
        if (audioRef.current.paused) {
            audioRef.current.currentTime = 0;
            audioRef.current.play().catch(e => alert("Lỗi: " + e.message));
        } else {
            audioRef.current.pause();
            audioRef.current.currentTime = 0;
        }
    };

    const softReset = () => {
        if (confirm("Bạn có chắc muốn làm mới chương trình?\n- Lịch sử trúng thưởng sẽ bị xóa.\n- Dữ liệu tham gia sẽ về trắng.\n- Màn hình sẽ quay lại ô Import data.")) {
            setWinners([]);
            if (offline) updateOfflineState({ winners: [] });
            syncImportData('');
            setShowDataTable(false);
            setCurrentPage(1);
            if (offline) updateOfflineState({ candidates: '' });
            else saveCandidates('');
            handleReset();
            setIsSpinning(false);
            addLog("SOFT_RESET", "Đã làm mới chương trình và đưa dữ liệu về trắng.");
            alert("Đã làm mới thành công!");
        }
    };

    const exportSystemLogs = () => {
        if (logs.length === 0) { alert("Chưa có nhật ký hệ thống!"); return; }
        let csvContent = "data:text/csv;charset=utf-8,\uFEFF";
        csvContent += "Thời Gian,Hành Động,Chi Tiết\n";
        logs.forEach(log => {
            const detail = log.detail.replace(/"/g, '""');
            csvContent += `"${log.time}","${log.action}","${detail}"\n`;
        });
        const encodedUri = encodeURI(csvContent);
        const link = document.createElement("a");
        link.setAttribute("href", encodedUri);
        const now = new Date();
        link.setAttribute("download", `system_log_${now.getHours()}h${now.getMinutes()}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    const exportWinners = () => {
        if (winners.length === 0) { alert("Chưa có dữ liệu!"); return; }
        let csvContent = "data:text/csv;charset=utf-8,\uFEFF";
        csvContent += "STT,Tên Giải,Tên Người Trúng,MSSV,Thời Gian\n";
        [...winners].reverse().forEach((w, index) => {
            const date = new Date(w.timestamp).toLocaleString('vi-VN');
            const winnerId = maskId ? maskIdentifier(w.id || '') : (w.id || '');
            const row = `${index + 1},"${(w.prizeName || "").replace(/"/g, '""')}","${(w.name || "").replace(/"/g, '""')}","${winnerId.replace(/"/g, '""')}","${date}"`;
            csvContent += row + "\n";
        });
        const encodedUri = encodeURI(csvContent);
        const link = document.createElement("a");
        link.setAttribute("href", encodedUri);
        const now = new Date();
        link.setAttribute("download", `ket_qua_lucky_draw_${now.getHours()}h${now.getMinutes()}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    const handleCSVUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files && e.target.files[0]) {
            const reader = new FileReader();
            reader.onload = (ev) => {
                const value = ev.target?.result as string;
                syncImportData(value);
                setLarkPendingData('');
                setLarkLoadedConfig('');
                setLarkConfirmed(false);
                setLarkError('');
                setShowDataTable(true);
                if (offline) updateOfflineState({ candidates: value });
                addLog("IMPORT_DATA", `Nhập dữ liệu từ CSV.`);
                alert("Đã tải dữ liệu!");
            };
            reader.readAsText(e.target.files[0]);
        }
    };

    const parsedCandidates = parseCandidates(inputText);
    const editableCandidates = parseEditableCandidates(inputText);
    const duplicateIds = getDuplicateIds(editableCandidates);
    const duplicateRowIndexes = new Set(duplicateIds.flatMap(item => item.rows.map(row => row.line - 1)));
    const larkCandidateIds = new Set(parsedCandidates.map(candidate => String(candidate.id || '').trim().toLowerCase()).filter(Boolean));
    const larkWinnerIds = new Set(winners.map(winner => String(winner.id || '').trim().toLowerCase()));
    const visibleCandidates = editableCandidates
        .map((candidate, index) => ({ candidate, index }))
        .filter(({ index }) => !showDuplicateOnly || !duplicateIds.length || duplicateRowIndexes.has(index));
    const totalPages = Math.max(1, Math.ceil(visibleCandidates.length / PAGE_SIZE));
    const remainingCount = larkConfirmed
        ? Array.from(larkCandidateIds).filter(id => !larkWinnerIds.has(id)).length
        : removeWinner ? parsedCandidates.length : Math.max(parsedCandidates.length - winners.length, 0);
    const pageStart = (currentPage - 1) * PAGE_SIZE;
    const paginatedCandidates = visibleCandidates.slice(pageStart, pageStart + PAGE_SIZE);

    useEffect(() => {
        setCurrentPage(page => Math.min(page, totalPages));
    }, [totalPages]);

    useEffect(() => {
        if (!duplicateIds.length) setShowDuplicateOnly(false);
    }, [duplicateIds.length]);

    const updateCandidateField = (index: number, field: 'id' | 'name', value: string) => {
        const rows = parseEditableCandidates(inputText);
        rows[index] = { ...rows[index], [field]: value };
        const next = serializeCandidates(rows);
        syncImportData(next);
        if (larkPendingData) {
            setLarkPendingData(next);
            setLarkConfirmed(false);
        }
        if (offline) updateOfflineState({ candidates: next });
        else saveCandidates(next);
    };
    const addCandidateRow = () => {
        const next = `${inputText}${inputText ? '\n' : ''}`;
        syncImportData(next);
        if (larkPendingData) setLarkConfirmed(false);
        if (offline) updateOfflineState({ candidates: next });
    };
    const removeCandidateRow = (index: number) => {
        const rows = parseEditableCandidates(inputText);
        rows.splice(index, 1);
        const next = serializeCandidates(rows);
        syncImportData(next);
        if (larkPendingData) {
            setLarkPendingData(next);
            setLarkConfirmed(false);
        }
        if (offline) updateOfflineState({ candidates: next });
    };
    const applyData = () => {
        const normalized = serializeCandidates(parseEditableCandidates(inputText).map(candidate => ({
            ...candidate,
            name: candidate.name.toLocaleUpperCase('vi-VN'),
        })));
        syncImportData(normalized);
        saveAppCandidates(normalized);
        if (larkPendingData) {
            setLarkPendingData(normalized);
            setLarkConfirmed(false);
        }
        setShowDataTable(true);
        setCurrentPage(1);
        addLog("APPLY_DATA", `Đã chuyển ${parseCandidates(normalized).length} dòng sang bảng.`);
    };
    const resetCandidateData = () => {
        if (!confirm('Đưa dữ liệu tham gia về trắng?')) return;
        syncImportData('');
        setLarkPendingData('');
        setLarkLoadedConfig('');
        setLarkConfirmed(false);
        setShowDataTable(false);
        setCurrentPage(1);
        if (offline) updateOfflineState({ candidates: '' });
        else saveCandidates('');
        addLog("RESET_DATA", "Đã đưa dữ liệu tham gia về trắng.");
    };
    const exitSession = () => {
        const url = new URL(window.location.href);
        url.searchParams.delete('session');
        window.location.assign(`${url.pathname}${url.search}`);
    };
    const expandNav = () => {
        if (navCollapseTimerRef.current !== null) window.clearTimeout(navCollapseTimerRef.current);
        navCollapseTimerRef.current = null;
        setNavExpanded(true);
    };
    const delayNavCollapse = () => {
        if (navCollapseTimerRef.current !== null) window.clearTimeout(navCollapseTimerRef.current);
        navCollapseTimerRef.current = window.setTimeout(() => {
            setNavExpanded(false);
            navCollapseTimerRef.current = null;
        }, 2000);
    };

    return (
        <div className="theme-bg theme-surface relative flex flex-col h-screen overflow-hidden bg-cover bg-center transition-all duration-500" style={{ ...themeStyle(theme, bgImage), ...backgroundEffectStyle(bgEffectsDraft) }}>
            <div className="absolute inset-0 bg-cover bg-center pointer-events-none mix-blend-screen" style={{ backgroundImage: "url('/particles.png')" }}></div>
            {/* Top Nav */}
            <div id="topNav" onPointerEnter={expandNav} onPointerLeave={delayNavCollapse} onFocusCapture={expandNav} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) delayNavCollapse(); }} className={`fixed top-5 md:top-auto bottom-auto md:bottom-5 right-5 z-[100] opacity-80 hover:opacity-100 transform scale-95 hover:scale-100 hover:-translate-y-1 transition-all duration-300 ${activeTab === 'stage' ? `nav-collapsed ${navExpanded ? 'nav-expanded' : ''}` : ''}`}>
                <div className="nav-shell rounded-full p-1.5 flex gap-1 shadow-2xl border border-white/20 bg-black/85 backdrop-blur-xl">
                    {activeTab === 'stage' && (
                        <button type="button" className="nav-reveal" aria-label="Mở điều hướng" onClick={expandNav}>
                            <i className="fa-solid fa-ellipsis"></i>
                        </button>
                    )}
                    <div className="nav-menu-items flex items-center gap-1">
                        {offline && <span className="px-3 py-2 text-xs font-bold text-red-100 bg-red-900/70 border border-red-500/40 rounded-full">OFFLINE</span>}
                        <button onClick={() => setActiveTab('settings')} className={`nav-btn rounded-full font-bold transition-all flex items-center gap-2 px-4 py-2 text-sm ${activeTab === 'settings' ? 'bg-red-600 text-white shadow-md' : 'text-white/80 hover:bg-white/10'}`}>
                            <i className="fa-solid fa-gear"></i> <span>Cấu hình</span>
                        </button>
                        <button onClick={() => setActiveTab('stage')} className={`nav-btn rounded-full font-bold transition-all flex items-center gap-2 px-4 py-2 text-sm ${activeTab === 'stage' ? 'bg-red-600 text-white shadow-md' : 'text-white/80 hover:bg-white/10'}`}>
                            <i className="fa-solid fa-tv"></i> <span>Sân khấu</span>
                        </button>
                        <button onClick={() => setActiveTab('fame')} className={`nav-btn rounded-full font-bold transition-all flex items-center gap-2 px-4 py-2 text-sm ${activeTab === 'fame' ? 'bg-red-600 text-white shadow-md' : 'text-white/80 hover:bg-white/10'}`}>
                            <i className="fa-solid fa-gift"></i> <span>Kết quả</span>
                        </button>
                    </div>
                </div>
            </div>

            <div className="flex-grow flex items-center justify-center p-4 relative w-full h-full">
                {/* Settings View */}
                <div className={`settings-theme w-full max-w-5xl h-[85vh] overflow-y-auto glass-panel rounded-3xl p-8 flex flex-col gap-6 relative z-10 animate-fade-in ${activeTab === 'settings' ? 'block' : 'hidden'}`}>
                    <div className="flex items-center justify-between border-b border-gray-200 pb-4">
                        <h2 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
                            <i className="fa-solid fa-sliders text-red-600"></i> Thiết lập sự kiện
                            {!offline && sessionId && <span className="rounded-full bg-red-50 px-3 py-1 text-sm font-bold text-red-700">{sessionId}</span>}
                        </h2>
                        <div className="flex gap-2">
                            {!offline && <button onClick={exitSession} className="text-xs px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-full border border-gray-300 transition-colors flex items-center gap-1" title="Thoát phiên quay số">
                                <i className="fa-solid fa-right-from-bracket"></i> Thoát phiên
                            </button>}
                            <button onClick={softReset} className="theme-danger text-xs px-4 py-2 bg-red-100 hover:bg-red-200 text-red-700 rounded-full border border-red-300 transition-colors flex items-center gap-1 font-bold" title="Làm mới và xóa dữ liệu tham gia">
                                <i className="fa-solid fa-rotate"></i> Làm mới
                            </button>
                            <button onClick={exportSystemLogs} className="text-xs px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-full border border-gray-300 transition-colors flex items-center gap-1" title="Tải file nhật ký hệ thống">
                                <i className="fa-solid fa-file-code"></i> Log Hệ Thống
                            </button>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8 flex-none overflow-visible">
                        <div className="flex flex-col gap-4 h-auto overflow-visible pr-2">
                            <div className="bg-gray-50 p-4 rounded-xl border border-gray-200">
                                <label className="block text-sm font-semibold text-gray-700 mb-2">1. Cấu hình chung:</label>
                                <div className="flex items-center justify-between mb-3">
                                    <span className="text-sm text-gray-600">Loại bỏ người đã thắng?</span>
                                    <label className="relative inline-flex items-center cursor-pointer">
                                        <input type="checkbox" checked={removeWinner} onChange={e => { const value = e.target.checked; setRemoveWinner(value); if (offline) updateOfflineState({ removeWinner: value }); }} className="sr-only peer" />
                                        <div className="w-9 h-5 bg-gray-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-red-600"></div>
                                    </label>
                                </div>
                                <div className="mb-3">
                                    <span className="mb-2 block text-sm font-semibold text-gray-700">Số người cần chọn</span>
                                    <div role="group" aria-label="Số người cần chọn" className="grid grid-cols-5 gap-2">
                                        {[1, 2, 3, 4, 5].map(count => <button key={count} type="button" aria-pressed={winnerCount === count} onClick={() => setWinnerCount(count)} className={`rounded-full border py-2 text-sm font-semibold transition-colors ${winnerCount === count ? 'border-red-700 bg-red-700 text-white shadow-sm' : 'border-gray-300 bg-white text-gray-700 hover:border-red-400 hover:text-red-700'}`}>{count}</button>)}
                                    </div>
                                </div>
                <div className="mb-3 flex items-center justify-between rounded-lg border border-gray-200 bg-white px-3 py-2">
                    <span className="text-sm text-gray-700">Đánh số thứ tự</span>
                    <input type="checkbox" checked={showWinnerOrder} onChange={e => { const value = e.target.checked; setShowWinnerOrder(value); if (offline) updateOfflineState({ numberMultiWinners: value }); else updateStateField('numberMultiWinners', value); }} className="h-4 w-4 accent-red-600" />
                </div>
                                {winnerCount > 1 && <DrawModeSelect sequential={sequentialMode} disabled={isSpinning} onChange={value => {
                                    setSequentialMode(value);
                                    if (offline) updateOfflineState({ sequentialMultiWinners: value });
                                    else updateStateField('sequentialMultiWinners', value);
                                }} />}
                                <div className="mb-4 rounded-xl border border-red-100 bg-white px-3 py-3">
                                    <label htmlFor="spin-duration" className="mb-2 flex items-center gap-2 text-sm font-semibold text-gray-700">
                                        <i className="fa-regular fa-clock text-red-600"></i>
                                        Thời gian quay: <span className="text-red-600">{spinDuration} giây</span>
                                    </label>
                                    <input id="spin-duration" type="range" min="3" max="10" step="1" value={spinDuration} onChange={e => setSpinDuration(Number(e.target.value))} className="w-full accent-red-600" />
                                    <div className="flex justify-between text-xs text-gray-500"><span>3 giây</span><span>10 giây</span></div>
                                </div>
                                <div className="mb-3 rounded-xl border border-gray-200 bg-white px-3 py-3">
                                    <label htmlFor="congrats-text" className="mb-1 block text-sm font-semibold text-gray-700">Câu chúc mừng</label>
                                    <input id="congrats-text" type="text" value={congratsText} placeholder={DEFAULT_CONGRATS} onChange={e => saveDisplayField('congratsText', e.target.value)} className="h-9 w-full rounded-lg border border-gray-300 px-3 text-sm uppercase text-gray-800 outline-none focus:border-red-400" />
                                    <p className="mt-1 text-[10px] italic text-gray-400">Để trống để dùng mặc định "{DEFAULT_CONGRATS}".</p>
                                    <span className="mb-1 mt-3 block text-sm font-semibold text-gray-700">Logo giữa vòng quay</span>
                                    <div className="flex items-center gap-2">
                                        <img src={wheelLogo || DEFAULT_LOGO} alt="Logo" className="h-10 w-10 rounded-full border border-gray-200 bg-white object-contain" />
                                        <input type="file" id="logoInput" accept="image/*" className="hidden" onChange={handleLogoUpload} />
                                        <label htmlFor="logoInput" className="flex-grow cursor-pointer rounded-full border border-gray-300 bg-white py-2 text-center text-sm font-medium text-gray-700 hover:border-red-300 hover:bg-red-50">
                                            <i className="fa-solid fa-image mr-1"></i> Đổi logo
                                        </label>
                                        <button type="button" onClick={() => saveDisplayField('wheelLogo', '')} disabled={!wheelLogo} className="min-w-[44px] rounded-full border border-gray-300 bg-white px-3 py-2 hover:border-red-300 hover:bg-red-50 disabled:opacity-40" title="Về logo mặc định">
                                            <i className="fa-solid fa-rotate-left"></i>
                                        </button>
                                    </div>
                                </div>
                                <div className="mb-4 rounded-xl border border-gray-200 bg-white p-3">
                                    <div className="mb-2 text-sm font-semibold text-gray-700">Màu giao diện</div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {THEME_PRESETS.map(preset => <button key={preset.color} type="button" disabled={themeSaving} title={preset.name} aria-label={preset.name} aria-pressed={themeDraft.toLowerCase() === preset.color} onClick={() => { setThemeSaved(false); setThemeDraft(preset.color); }} className="h-9 w-9 rounded-full border-2 border-white shadow ring-1 ring-gray-300 aria-pressed:ring-2 aria-pressed:ring-gray-900" style={{ backgroundColor: preset.color }} />)}
                                        <label className="flex items-center gap-2 text-sm text-gray-700">Tùy chỉnh
                                            <input aria-label="Màu tùy chỉnh" type="color" disabled={themeSaving} value={themeDraft} onChange={event => { setThemeSaved(false); setThemeDraft(event.target.value); }} className="h-9 w-10 cursor-pointer rounded border border-gray-300 bg-white p-1" />
                                        </label>
                                    </div>
                                    <div className="mt-3 flex items-center gap-3 rounded-lg bg-slate-950 p-3" style={{ '--theme': themeDraft } as React.CSSProperties}>
                                        <div aria-hidden="true" className="h-12 w-12 rounded-full border-2" style={{ borderColor: themeDraft, background: `repeating-conic-gradient(${themeDraft} 0deg 30deg, #070c18 30deg 60deg)`, boxShadow: `0 0 12px ${themeDraft}` }} />
                                        <span className="flex-1 text-sm font-bold text-white">Lucky Draw</span>
                                        <button type="button" className="theme-preview-apply rounded-full px-4 py-2 text-sm font-bold text-white" style={{ backgroundColor: themeDraft }} disabled={themeSaving} onClick={() => saveTheme(themeDraft)} aria-live="polite">{themeSaving ? 'Đang lưu…' : themeSaved ? '✓ Đã áp dụng' : 'Áp dụng'}</button>
                                    </div>
                                    <button type="button" disabled={themeSaving} onClick={() => saveTheme(DEFAULT_THEME)} className="mt-3 text-sm font-semibold text-gray-600 hover:text-red-700">Khôi phục màu gốc</button>
                                    {themeError && <p role="alert" className="mt-2 text-sm text-red-700">{themeError}</p>}

                                </div>
                                <div className="relative mb-3">
                                    <div className="flex gap-2">
                                        <input type="file" id="bgInput" accept="image/*" className="hidden" onChange={handleBgUpload} />
                                        <label htmlFor="bgInput" className="cursor-pointer min-w-0 flex-1 flex items-center justify-center gap-2 bg-white text-gray-700 border border-gray-300 hover:border-red-300 hover:bg-red-50 transition-all py-2 rounded-full text-sm font-medium shadow-sm">
                                            <i className="fa-solid fa-image"></i> Đổi ảnh nền
                                        </label>
                                        <button type="button" onClick={resetBackground} disabled={bgImage === DEFAULT_BG} aria-label="Khôi phục ảnh nền gốc" title="Khôi phục ảnh nền gốc" className="shrink-0 rounded-full border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:border-red-300 hover:bg-red-50 disabled:opacity-40">
                                            Về ảnh gốc
                                        </button>
                                    </div>
                                    {bgError && <p role="alert" className="mt-2 text-sm text-red-700">{bgError}</p>}
                                </div>

                                <div className="mb-3 rounded-xl border border-gray-200 bg-white p-3">
                                    <div className="mb-3 text-sm font-semibold text-gray-700">Hiệu ứng ảnh nền</div>
                                    <label htmlFor="background-blur" className="flex justify-between text-sm text-gray-700"><span>Làm mờ</span><span>{bgEffectsDraft.blur}px</span></label>
                                    <input id="background-blur" type="range" min="0" max="20" step="1" value={bgEffectsDraft.blur} disabled={effectsSaving} onChange={event => { setEffectsSaved(false); setBgEffectsDraft(previous => ({ ...previous, blur: Number(event.target.value) })); }} className="mb-3 w-full accent-red-600" />
                                    <label htmlFor="background-opacity" className="flex justify-between text-sm text-gray-700"><span>Độ đậm</span><span>{bgEffectsDraft.opacity}%</span></label>
                                    <input id="background-opacity" type="range" min="0" max="100" step="5" value={bgEffectsDraft.opacity} disabled={effectsSaving} onChange={event => { setEffectsSaved(false); setBgEffectsDraft(previous => ({ ...previous, opacity: Number(event.target.value) })); }} className="mb-3 w-full accent-red-600" />
                                    <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={bgEffectsDraft.grayscale} disabled={effectsSaving} onChange={event => { setEffectsSaved(false); setBgEffectsDraft(previous => ({ ...previous, grayscale: event.target.checked })); }} className="h-4 w-4 accent-red-600" /> Đen trắng</label>
                                    <div className="mt-3 flex flex-wrap gap-2">
                                        <button type="button" disabled={effectsSaving} onClick={() => saveBackgroundEffects(bgEffectsDraft)} className="rounded-full bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" aria-live="polite">{effectsSaving ? 'Đang lưu…' : effectsSaved ? '✓ Đã áp dụng' : 'Áp dụng hiệu ứng'}</button>
                                        <button type="button" disabled={effectsSaving} onClick={() => saveBackgroundEffects(DEFAULT_BACKGROUND_EFFECTS)} className="rounded-full border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 disabled:opacity-60">Khôi phục</button>
                                    </div>
                                    {effectsError && <p role="alert" className="mt-2 text-sm text-red-700">{effectsError}</p>}
                                </div>

                                <div className="relative pt-2 border-t border-gray-200">
                                    <label className="text-xs font-semibold text-gray-500 uppercase mb-1 block">Nhạc nền khi quay</label>
                                    <div className="flex items-center gap-2">
                                        <input type="file" id="soundInput" accept="audio/*" className="hidden" onChange={handleSoundUpload} />
                                        <label htmlFor="soundInput" className="cursor-pointer flex-grow flex items-center justify-center gap-2 bg-white text-red-600 border border-red-300 hover:bg-red-50 transition-all py-2 rounded-full text-sm font-medium shadow-sm">
                                            <i className="fa-solid fa-music"></i> <span>{soundName}</span>
                                        </label>
                                        <button onClick={testSound} className="px-3 py-2 min-w-[44px] bg-white border border-gray-300 rounded-full hover:border-red-300 hover:bg-red-50" title="Nghe thử / Dừng">
                                            <i className="fa-solid fa-play"></i>
                                        </button>
                                        <button onClick={clearSound} className="px-3 py-2 min-w-[44px] bg-white border border-gray-300 rounded-full hover:border-red-300 hover:bg-red-50" title="Xóa nhạc (Về mặc định)">
                                            <i className="fa-solid fa-trash"></i>
                                        </button>
                                    </div>
                                    <p className="text-[10px] text-gray-400 mt-1 italic">*Lưu ý: Màn hình chiếu cần bấm nút "Bật âm thanh" xuất hiện lần đầu.</p>
                                </div>
                            </div>                        </div>

                        <div className="flex flex-col h-auto min-h-0">
                            <section className="mb-3 rounded-xl border border-sky-200 bg-sky-50 p-3">
                                <div className="mb-2 flex items-center justify-between gap-2">
                                    <strong className="text-sm text-sky-950">Đồng bộ danh sách từ Lark</strong>
                                </div>
                                <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                                    <label className="min-w-0">
                                        <span className="mb-1 block text-xs font-semibold text-sky-950">Khóa proxy</span>
                                        <input aria-label="Khóa proxy" type="password" value={larkAccessKey} onChange={e => setLarkAccessKey(e.target.value)} placeholder="Nhập khóa proxy" className="h-9 w-full min-w-0 rounded-lg border border-sky-200 bg-white px-3 text-xs text-gray-800 outline-none focus:border-sky-500" />
                                    </label>
                                    <label className="min-w-0">
                                        <span className="mb-1 block text-xs font-semibold text-sky-950">Chọn ID</span>
                                        <select aria-label="Chọn ID" value={larkIdField} onChange={e => setLarkIdField(e.target.value as 'phone' | 'studentId')} className="h-9 w-full min-w-0 rounded-lg border border-sky-200 bg-white px-3 text-xs text-gray-800">
                                            <option value="studentId">Mã số học sinh/sinh viên</option>
                                            <option value="phone">Số điện thoại liên hệ</option>
                                        </select>
                                    </label>
                                </div>
                                <div className="mt-2 flex flex-wrap items-center gap-2">
                                    <button type="button" onClick={() => void refreshLarkCandidates()} disabled={larkLoading || isSpinning} className="rounded-full bg-sky-800 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-900 disabled:opacity-50">
                                        <i className={`fa-solid ${larkLoading ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-down'} mr-1`}></i>{larkLoading ? 'Đang tải…' : 'Import từ Lark'}
                                    </button>
                                    <button type="button" onClick={() => void refreshLarkCandidates()} disabled={larkLoading || isSpinning} aria-label="Refresh danh sách từ Lark" title="Refresh danh sách từ Lark" className="rounded-full border border-sky-300 bg-white px-3 py-2 text-xs font-semibold text-sky-900 hover:bg-sky-100 disabled:opacity-50">
                                        <i className={`fa-solid ${larkLoading ? 'fa-spinner fa-spin' : 'fa-rotate'}`} aria-hidden="true"></i>
                                    </button>
                                    {larkPendingData && <span className="text-xs font-medium text-sky-950">{parseCandidates(larkPendingData).length} người · Workshop {sessionId}</span>}
                                    {larkPendingData && <button type="button" onClick={() => { setLarkPendingData(''); setLarkLoadedConfig(''); setLarkConfirmed(false); setLarkError(''); }} className="text-xs font-semibold text-sky-900 underline">Dùng danh sách thủ công/CSV</button>}
                                </div>
                                {larkError && <p role="alert" className="mt-2 text-xs font-medium text-red-800">{larkError}</p>}
                                {larkPendingData && !larkConfirmed && <p className="mt-2 text-xs text-sky-950">{duplicateIds.length ? `Sửa hoặc xóa ${duplicateIds.length} ID trùng trong bảng bên dưới trước khi xác nhận.` : 'Kiểm tra bảng bên dưới rồi xác nhận. Chỉnh sửa danh sách sẽ yêu cầu tải lại.'}</p>}
                            </section>
                            <div className="block text-sm font-semibold text-gray-700 mb-2 flex justify-between items-center">
                                <span>3. Danh sách tham gia:</span>
                                <div className="flex items-center gap-2">
                            <span className="text-xs bg-red-100 text-red-800 px-2 py-1 rounded-full font-bold">{parsedCandidates.length}</span>
                                    <label className="flex items-center gap-1 text-xs text-gray-600 font-medium cursor-pointer" title="Giữ 3 ký tự đầu và 4 ký tự cuối">
                                        <input
                                            type="checkbox"
                                            checked={maskId}
                                            onChange={e => {
                                                const value = e.target.checked;
                                                setMaskId(value);
                                                if (offline) updateOfflineState({ maskId: value });
                                                else updateStateField('maskId', value);
                                            }}
                                        />
                                        Che ID
                                    </label>
                                    <div className="relative group">
                                        <input type="file" id="csvInput" accept=".csv" className="hidden" onChange={handleCSVUpload} />
                                        <label htmlFor="csvInput" className="cursor-pointer text-xs text-red-600 hover:underline font-semibold">
                                            <i className="fa-solid fa-upload"></i> CSV
                                        </label>
                                    </div>
                                    {showDataTable && <button type="button" onClick={() => setShowDataTable(false)} className="text-xs text-red-600 hover:underline font-semibold">Import data</button>}
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-2 mb-3 sm:grid-cols-4">
                                <div className="rounded-lg border border-red-100 bg-red-50 px-3 py-2">
                                    <div className="text-[10px] uppercase text-red-600">Tham gia</div>
                                    <div className="text-xl font-bold text-red-900">{parsedCandidates.length}</div>
                                </div>
                                <div className="rounded-lg border border-gray-200 bg-gray-100 px-3 py-2">
                                    <div className="text-[10px] uppercase text-gray-600">Đã quay</div>
                                    <div className="text-xl font-bold text-gray-900">{winners.length}</div>
                                </div>
                                <div className="rounded-lg border border-red-100 bg-white px-3 py-2">
                                    <div className="text-[10px] uppercase text-red-600">Còn lại</div>
                                    <div className="text-xl font-bold text-gray-900">{remainingCount}</div>
                                </div>
                                <button type="button" onClick={() => { setShowDuplicateOnly(value => !value); setCurrentPage(1); }} disabled={!duplicateIds.length} aria-pressed={showDuplicateOnly && duplicateIds.length > 0} title={showDuplicateOnly ? 'Hiện toàn bộ danh sách' : 'Chỉ hiện các dòng có ID trùng'} className={`theme-warning rounded-lg border px-3 py-2 text-left disabled:cursor-default ${duplicateIds.length ? 'cursor-pointer border-red-200 bg-red-50 hover:bg-red-100' : 'border-gray-200 bg-gray-50'}`}>
                                    <div className={`text-[10px] uppercase ${duplicateIds.length ? 'text-red-600' : 'text-gray-500'}`}>{showDuplicateOnly && duplicateIds.length ? 'Đang lọc ID trùng' : 'ID trùng'}</div>
                                    <div className={`text-xl font-bold ${duplicateIds.length ? 'text-red-900' : 'text-gray-700'}`}>{duplicateIds.length}</div>
                                </button>
                            </div>
                            {showDataTable ? (
                                <>
                            <div className="h-[min(55vh,520px)] min-h-0 overflow-y-auto rounded-xl border border-gray-300 bg-white/50 shadow-inner">
                                <table className="w-full text-xs">
                                    <thead className="sticky top-0 z-10 bg-gray-100/95 text-left text-[11px] uppercase text-gray-500">
                                        <tr>
                                            <th className="p-2 font-semibold">ID</th>
                                            <th className="p-2 font-semibold">Họ và tên</th>
                                            <th className="w-16 p-2 text-center font-semibold">Xóa</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {paginatedCandidates.map(({ candidate, index }) => (
                                            <tr key={index} className={`theme-warning border-t border-gray-200 ${duplicateRowIndexes.has(index) ? 'bg-red-50' : ''}`}>
                                                <td className="p-1 align-top">
                                                    <input
                                                        aria-label={`ID dòng ${index + 1}`}
                                                        value={maskId ? maskIdentifier(candidate.id) : candidate.id}
                                                        readOnly={maskId}
                                                        onChange={e => updateCandidateField(index, 'id', e.target.value)}
                                                        className="w-full min-w-0 rounded border border-gray-300 bg-white px-2 py-1 font-mono text-xs text-gray-700 outline-none focus:border-red-500 focus:ring-2 focus:ring-red-200"
                                                        placeholder="MSSV / SĐT / STT"
                                                    />
                                                </td>
                                                <td className="p-1 align-top">
                                                    <input
                                                        aria-label={`Họ và tên dòng ${index + 1}`}
                                                        value={candidate.name}
                                                        onChange={e => updateCandidateField(index, 'name', e.target.value)}
                                                        className="w-full min-w-0 rounded border border-gray-300 bg-white px-2 py-1 text-xs text-gray-700 outline-none focus:border-red-500 focus:ring-2 focus:ring-red-200"
                                                        placeholder="Nguyễn Văn A"
                                                    />
                                                </td>
                                                <td className="p-1 text-center align-top">
                                                    <button type="button" onClick={() => removeCandidateRow(index)} className="theme-danger rounded px-2 py-1 text-xs text-red-500 hover:bg-red-50" aria-label={`Xóa dòng ${index + 1}`}>
                                                        Xóa
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <div className="mt-2 flex items-center justify-between gap-2 text-xs text-gray-500">
                                <span>Trang {currentPage} / {totalPages}</span>
                                <div className="flex gap-1">
                                    <button type="button" onClick={() => setCurrentPage(page => Math.max(1, page - 1))} disabled={currentPage === 1} className="rounded border border-gray-300 bg-white px-2 py-1 disabled:cursor-not-allowed disabled:opacity-40">Trước</button>
                                    <button type="button" onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))} disabled={currentPage === totalPages} className="rounded border border-gray-300 bg-white px-2 py-1 disabled:cursor-not-allowed disabled:opacity-40">Sau</button>
                                </div>
                            </div>
                            {larkPendingData && <div className="mt-3 flex flex-wrap items-center justify-end gap-3 border-t border-sky-200 pt-3">
                                {larkError && <p role="alert" className="mr-auto text-xs font-medium text-red-800">{larkError}</p>}
                                {larkPendingData && <p className="mr-auto text-xs text-sky-950">{duplicateIds.length ? `Sửa hoặc xóa ${duplicateIds.length} ID trùng trước khi xác nhận.` : 'Kiểm tra danh sách lần cuối trước khi xác nhận.'}</p>}
                                <button type="button" onClick={confirmLarkCandidates} disabled={larkConfirmed} className="rounded-full bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">{larkConfirmed ? 'Đã xác nhận danh sách' : 'Xác nhận dữ liệu'}</button>
                            </div>}
                            <p className="mt-2 text-[11px] text-gray-500">Bật “Che ID” sẽ giữ 3 ký tự đầu và 4 ký tự cuối. Dữ liệu gốc vẫn dùng để quay số.</p>
                            <div className="flex gap-2 mt-2">
                                <button onClick={resetCandidateData} className="theme-danger text-xs text-red-500 hover:underline">Reset data</button>
                                <button onClick={addCandidateRow} className="text-xs text-red-600 hover:underline">Thêm dòng</button>
                                <button onClick={() => { syncImportData(SAMPLE_DATA_STR); if (offline) updateOfflineState({ candidates: SAMPLE_DATA_STR }); addLog("ADD_SAMPLE", "Thêm dữ liệu mẫu."); }} className="text-xs text-red-600 hover:underline ml-auto">Mẫu</button>
                            </div>
                                </>
                            ) : (
                                <>
                                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                        <label className="block text-xs font-semibold text-gray-600">
                                            <span className="mb-1 block">ID</span>
                                            <textarea
                                                value={inputIds}
                                                onChange={e => updateImportColumns(e.target.value, inputNames)}
                                                className="lined-textarea h-[min(38vh,360px)] min-h-[180px] w-full resize-none rounded-xl border border-gray-300 bg-white/50 p-3 font-mono text-sm text-gray-700 shadow-inner outline-none focus:border-transparent focus:ring-2 focus:ring-red-500"
                                                spellCheck="false"
                                            />
                                        </label>
                                        <label className="block text-xs font-semibold text-gray-600">
                                            <span className="mb-1 block">Họ và tên</span>
                                            <textarea
                                                value={inputNames}
                                                onChange={e => updateImportColumns(inputIds, e.target.value)}
                                                className="lined-textarea h-[min(38vh,360px)] min-h-[180px] w-full resize-none rounded-xl border border-gray-300 bg-white/50 p-3 text-sm text-gray-700 shadow-inner outline-none focus:border-transparent focus:ring-2 focus:ring-red-500"
                                                spellCheck="false"
                                            />
                                        </label>
                                    </div>
                                    <p className="mt-2 text-[11px] text-gray-500">Dán riêng từng cột từ Excel. Dòng ID thứ nhất ghép với họ tên thứ nhất.</p>
                                    <div className="flex gap-2 mt-2">
                                        <button onClick={applyData} className="rounded-full bg-red-700 px-4 py-2 text-xs font-semibold text-white hover:bg-red-800">Apply data</button>
                                        <button onClick={resetCandidateData} className="theme-danger text-xs text-red-500 hover:underline">Reset data</button>
                                        <button onClick={() => { syncImportData(SAMPLE_DATA_STR); if (offline) updateOfflineState({ candidates: SAMPLE_DATA_STR }); addLog("ADD_SAMPLE", "Thêm dữ liệu mẫu."); }} className="text-xs text-red-600 hover:underline ml-auto">Mẫu</button>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                    <div className="mt-4 text-center">
                        <button onClick={() => setActiveTab('stage')} className="px-10 py-3 bg-gradient-to-r from-red-700 to-red-500 hover:from-red-800 hover:to-red-600 text-white font-bold rounded-full shadow-lg shadow-red-900/20 transition-all transform hover:scale-105">
                            <i className="fa-solid fa-check mr-2"></i> Hoàn tất & Vào Sân khấu
                        </button>
                    </div>
                </div>

                {/* Stage View */}
                <div className={activeTab === 'stage' ? 'flex items-center justify-center w-full h-full' : 'hidden'}>
                    <Stage
                        displayId={displayId}
                        displayPrevId={displayPrevId}
                        displayNextId={displayNextId}
                        displayName={displayName}
                        showName={showName}
                        isRolling={isRolling}
                        onSpin={startAutoSpin}
                        isSpinning={isSpinning}
                        showModal={showModal}
                        maskId={maskId}
                        multiDisplayIds={multiDisplayIds}
                        showWinnerOrder={showWinnerOrder}
                        sequentialDisplay={sequentialDisplay}
                        wheelLogo={wheelLogo}
                    />
                </div>

                {/* Fame View */}
                <div className={`w-full max-w-6xl h-[85vh] glass-panel rounded-3xl p-8 flex flex-col relative z-10 animate-fade-in ${activeTab === 'fame' ? 'block' : 'hidden'}`}>
                    <div className="flex items-center justify-between mb-6 border-b border-gray-200 pb-4">
                        <div>
                            <h2 className="text-3xl font-bold text-gray-800 uppercase tracking-wide">
                                <i className="fa-solid fa-gift text-red-500 mr-2"></i> Danh Sách Trúng Thưởng
                            </h2>
                            <p className="text-gray-500 text-sm mt-1">Lịch sử các giải thưởng đã trao</p>
                        </div>
                        <div className="flex gap-2">
                            <button onClick={() => { addLog("SHOW_WINNERS", "Hiển thị danh sách trúng thưởng lên màn hình chiếu"); appCommand('SHOW_WINNERS_LIST', winners); }} className="px-4 py-2 text-sm text-purple-600 hover:bg-purple-50 rounded-lg transition-colors border border-purple-200 font-semibold shadow-sm flex items-center gap-2">
                                <i className="fa-solid fa-tv"></i> Chiếu DS
                            </button>
                            <button onClick={() => { addLog("BACK_TO_SPIN", "Quay lại màn hình quay số"); appCommand('BACK_TO_SPIN'); }} className="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg transition-colors border border-gray-300 font-semibold shadow-sm flex items-center gap-2">
                                <i className="fa-solid fa-rotate-left"></i> Ẩn / Back
                            </button>
                            <div className="w-[1px] h-8 bg-gray-300 mx-2"></div>
                            <button onClick={exportWinners} className="px-4 py-2 text-sm text-green-600 hover:bg-green-50 rounded-lg transition-colors border border-green-200 font-semibold shadow-sm flex items-center gap-2">
                                <i className="fa-solid fa-file-excel"></i> Xuất danh sách
                            </button>
                            <button onClick={() => { if (confirm("Bạn có chắc?")) { setWinners([]); saveAppWinners([]); addLog("CLEAR_HISTORY", "Xóa lịch sử trúng thưởng."); } }} className="px-4 py-2 text-sm text-red-500 hover:bg-red-50 rounded-lg transition-colors border border-red-100 flex items-center gap-2">
                                <i className="fa-solid fa-trash-can"></i> Xóa lịch sử
                            </button>
                        </div>
                    </div>

                    {winners.length === 0 ? (
                        <div className="flex-grow flex flex-col items-center justify-center text-gray-400">
                            <div className="w-24 h-24 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                                <i className="fa-solid fa-box-open text-4xl opacity-30"></i>
                            </div>
                            <p>Chưa có ai trúng thưởng.</p>
                            <button onClick={() => setActiveTab('stage')} className="mt-4 px-6 py-2 bg-blue-100 text-blue-600 rounded-lg hover:bg-blue-200 transition-colors font-semibold">
                                Quay ngay
                            </button>
                        </div>
                    ) : (
                        <div className="flex-grow overflow-y-auto pr-2 flex flex-col gap-3 pb-10">
                            {winners.map((w, index) => (
                                <div key={index} className="winner-card bg-white p-4 rounded-2xl shadow-sm border border-gray-100 flex items-center gap-4 animate-fade-up" style={{ animationDelay: `${index * 50}ms` }}>
                                    {w.prizeImage && <div className="w-16 h-16 bg-gray-50 rounded-xl p-1 flex-shrink-0 border border-gray-100">
                                        <img src={w.prizeImage} className="w-full h-full object-contain" alt="Prize" />
                                    </div>}
                                    <div className="flex-grow min-w-0">
                                        <div className="text-xs font-bold text-yellow-600 uppercase mb-0.5 tracking-wide truncate">{w.prizeName}</div>
                                        <div className="text-lg font-bold text-gray-800 uppercase truncate">{w.name || "Ẩn danh"}</div>
                                        <div className="text-sm font-mono text-red-600 font-semibold">{maskId ? maskIdentifier(w.id) : w.id}</div>
                                    </div>
                                    <div className="text-xs text-gray-400 whitespace-nowrap">#{winners.length - index}</div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>

            {/* Winner Modal */}
            <div className={`theme-bg fixed inset-0 z-[60] flex items-center justify-center transition-opacity duration-500 bg-cover bg-center ${showModal && activeTab === 'stage' ? 'opacity-100' : 'opacity-0 pointer-events-none'}`} style={themeStyle(theme, bgImage)} onClick={handleCloseModal}>
                <div className="absolute inset-0 bg-cover bg-center pointer-events-none mix-blend-screen" style={{ backgroundImage: "url('/particles.png')" }}></div>
                <div className={`relative z-10 -translate-y-5 p-8 max-w-4xl w-[90%] max-h-[90vh] overflow-y-auto text-center transform transition-transform duration-500 ${showModal && activeTab === 'stage' ? 'scale-100' : 'scale-75'}`} onClick={e => e.stopPropagation()}>
                    <div className={`flex flex-col items-center justify-center ${modalWinners.length > 1 ? 'gap-2' : 'gap-4'}`}>
                        <div className="text-[1.95rem] md:text-[2.44rem] font-bold text-white uppercase tracking-widest display-text animate-fade-down">
                            Xin chúc mừng
                        </div>
                        <FitText className={`font-extrabold text-white uppercase display-text animate-fade-down ${modalWinners.length > 1 ? 'text-[1.95rem] md:text-[3.25rem] mb-1' : 'text-[2.44rem] md:text-[4.06rem] mb-2'}`}>
                            {congratsText.trim() || DEFAULT_CONGRATS}
                        </FitText>
                        {(modalWinners.length > 1 ? modalWinners : [modalData]).map((winner, index) => (
                            <div key={index} className={`w-full ${showWinnerOrder && modalWinners.length > 1 ? 'grid grid-cols-[45px_minmax(0,1fr)] items-center gap-x-4' : `flex flex-col items-center ${modalWinners.length > 1 ? 'gap-1' : ''}`}`}>
                                {showWinnerOrder && modalWinners.length > 1 && <span className="display-text row-span-2 inline-flex h-[45px] w-[45px] items-center justify-center rounded-full border-[3px] border-white text-[1.3125rem] font-bold leading-none text-white">{String(index + 1).padStart(2, '0')}</span>}
                                <FitText className={`font-extrabold text-yellow-300 neon-text-gold uppercase leading-tight ${modalWinners.length > 1 ? 'text-2xl md:text-4xl my-0' : 'text-4xl md:text-6xl my-1'}`}>{winner.name || '(Không có tên)'}</FitText>
                                <FitText className={`font-bold text-white font-sans tracking-widest display-text ${modalWinners.length > 1 ? 'text-xl md:text-3xl' : 'text-3xl md:text-5xl'}`}>{maskId ? maskIdentifier(winner.id) : winner.id}</FitText>
                                {showWinnerOrder && modalWinners.length > 1 && index < modalWinners.length - 1 && <div className="col-span-2 mt-2 w-full border-t border-white/50 shadow-[0_0_8px_rgba(255,255,255,0.55)]" />}
                            </div>
                        ))}

                        <div className="flex justify-center gap-4 mt-8">
                            <button onClick={handleCloseModal} className="px-8 py-3 bg-white/10 hover:bg-white/20 text-white font-bold rounded-full text-lg transition-colors flex items-center gap-2 backdrop-blur-md border border-red-500/40">
                                <i className="fa-solid fa-rotate-left"></i> Quay về
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};

const SessionGate = ({ onEnter }: { onEnter: (code: string) => void }) => {
    const [mode, setMode] = useState<'create' | 'join' | null>(null);
    const [code, setCode] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const submit = async (event: React.FormEvent) => {
        event.preventDefault();
        const sessionId = normalizeSessionId(code);
        setError('');
        if (!isValidSessionId(sessionId)) { setError('Mã phiên chỉ gồm chữ cái, chữ số, dấu gạch dưới, dấu chấm hoặc gạch ngang; tối đa 768 ký tự.'); return; }
        setBusy(true);
        try {
            const success = mode === 'create' ? await createSession(sessionId) : await joinSession(sessionId);
            if (!success) { setError(mode === 'create' ? 'Mã đã tồn tại. Hãy chọn mã khác.' : 'Không tìm thấy phiên này.'); return; }
            onEnter(sessionId);
        } catch {
            setError('Không thể kết nối Firebase. Kiểm tra kết nối hoặc quyền truy cập.');
        } finally { setBusy(false); }
    };
    return <main className="min-h-screen flex items-center justify-center bg-[radial-gradient(ellipse_at_50%_35%,#2a0202_0%,#120000_55%,#000000_100%)] p-6 text-white">
        <section className="w-full max-w-md rounded-3xl border border-white/15 bg-black/40 p-8 text-white shadow-2xl backdrop-blur-md">
            <h1 className="text-2xl font-black">Lucky Draw</h1>
            <p className="mt-2 text-white/70">Tạo phiên riêng hoặc nhập mã để tham gia.</p>
            {!mode ? <div className="mt-7 grid gap-3">
                <button onClick={() => setMode('create')} className="rounded-xl bg-red-700 px-5 py-3 font-bold text-white">Tạo phiên quay số</button>
                <button onClick={() => setMode('join')} className="rounded-xl border border-white/30 bg-white/5 px-5 py-3 font-bold text-white hover:bg-white/10">Tham gia phiên</button>
            </div> : <form onSubmit={submit} className="mt-7 grid gap-4">
                <label className="font-semibold">{mode === 'create' ? 'Đặt mã phiên' : 'Nhập mã phiên'}
                    <input autoFocus value={code} onChange={event => setCode(event.target.value.replace(/[^a-z0-9_.-]/gi, '').toUpperCase())} className="mt-2 w-full rounded-xl border border-white/30 bg-black/30 px-4 py-3 text-white uppercase tracking-[0.25em] outline-none placeholder:text-white/40 focus:border-red-500" placeholder="VD: 01_APL.1026_50-023_2" />
                </label>
                {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
                <button disabled={busy} className="rounded-xl bg-red-700 px-5 py-3 font-bold text-white disabled:opacity-60">{busy ? 'Đang xử lý…' : mode === 'create' ? 'Tạo và vào phiên' : 'Tham gia'}</button>
                <button type="button" onClick={() => { setMode(null); setError(''); }} className="text-sm font-semibold text-white/70">Quay lại</button>
            </form>}
        </section>
    </main>;
};

export default function App() {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    const query = new URLSearchParams(window.location.search);
    const isProjector = query.get('projector') === 'true';
    const isAdmin = pathname === '/admin' || query.get('admin') === 'true';
    const isOffline = query.get('offline') === 'true';
    const sessionId = normalizeSessionId(query.get('session') || '');
    const [authStatus, setAuthStatus] = useState<'pending' | 'ready' | 'error'>(isOffline ? 'ready' : 'pending');

    useEffect(() => {
        if (isOffline) { setAuthStatus('ready'); return; }
        let active = true;
        ensureSessionAuth().then(() => { if (active) setAuthStatus('ready'); }).catch(() => { if (active) setAuthStatus('error'); });
        return () => { active = false; };
    }, [isOffline]);

    if (!isOffline && authStatus !== 'ready') return <main className="min-h-screen flex items-center justify-center bg-[radial-gradient(ellipse_at_50%_35%,#2a0202_0%,#120000_55%,#000000_100%)] p-6 text-center text-white">
        <p>{authStatus === 'pending' ? 'Đang kết nối…' : 'Không thể kết nối dịch vụ xác thực Firebase. Vui lòng thử lại.'}</p>
    </main>;

    if (!isOffline && !isAdmin && !isValidSessionId(sessionId)) return <SessionGate onEnter={code => {
        query.set('session', code);
        window.history.replaceState({}, '', `${window.location.pathname}?${query.toString()}`);
        window.location.reload();
    }} />;

    if (isProjector) {
        return <ProjectorView offline={isOffline} sessionId={sessionId} />;
    }

    if (isAdmin && !isOffline) {
        return <AdminPanel sessionId={isValidSessionId(sessionId) ? sessionId : ''} />;
    }

    return <ControlView offline={isOffline} sessionId={sessionId} />;
}
