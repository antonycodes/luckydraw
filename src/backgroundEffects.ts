export type BackgroundEffects = {
    blur: number;
    opacity: number;
    grayscale: boolean;
};

export const DEFAULT_BACKGROUND_EFFECTS: BackgroundEffects = { blur: 0, opacity: 100, grayscale: false };

export const normalizeBackgroundEffects = (value: unknown): BackgroundEffects => {
    const input = value && typeof value === 'object' ? value as Partial<BackgroundEffects> : {};
    const clamp = (number: unknown, max: number, fallback: number) =>
        typeof number === 'number' && Number.isFinite(number) ? Math.min(max, Math.max(0, number)) : fallback;
    return { blur: clamp(input.blur, 20, 0), opacity: clamp(input.opacity, 100, 100), grayscale: input.grayscale === true };
};

export const sameBackgroundEffects = (a: BackgroundEffects, b: BackgroundEffects) =>
    a.blur === b.blur && a.opacity === b.opacity && a.grayscale === b.grayscale;
