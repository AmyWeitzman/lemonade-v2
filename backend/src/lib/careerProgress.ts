/**
 * Career Progress Tracking
 * 
 * Tracks progress for special career paths: Writing, Music, Acting
 */

export interface WritingProgress {
  books: Array<{
    timeBlocksSpent: number;
    isPublished: boolean;
    publishedYear?: number;
    income?: number;
  }>;
  currentBookTimeBlocks?: number; // Time blocks on current unpublished book
}

export interface MusicProgress {
  releases: Array<{
    type: 'EP' | 'Album';
    releaseYear: number;
    income: number;
  }>;
}

export interface ActingProgress {
  roles: Array<{
    type: 'Commercial' | 'Movie' | 'TV Show';
    year: number;
    income: number;
    wasSuccessful: boolean;
  }>;
  hasAgent: boolean; // Future feature
}

/**
 * Update writing progress when "Write a Book" action completes.
 */
export function addWritingTimeBlocks(
  progress: WritingProgress | null,
  timeBlocks: number,
): WritingProgress {
  const current = progress ?? { books: [] };
  return {
    ...current,
    currentBookTimeBlocks: (current.currentBookTimeBlocks ?? 0) + timeBlocks,
  };
}

/**
 * Publish a book (self-publish or publisher accepted).
 */
export function publishBook(
  progress: WritingProgress | null,
  year: number,
  income: number,
): WritingProgress {
  const current = progress ?? { books: [], currentBookTimeBlocks: 0 };
  const timeBlocksSpent = current.currentBookTimeBlocks ?? 0;

  return {
    books: [
      ...current.books,
      {
        timeBlocksSpent,
        isPublished: true,
        publishedYear: year,
        income,
      },
    ],
    currentBookTimeBlocks: 0, // Reset for next book
  };
}

/**
 * Check if player has an unpublished book ready (20+ time blocks).
 */
export function hasUnpublishedBook(progress: WritingProgress | null): boolean {
  const timeBlocks = progress?.currentBookTimeBlocks ?? 0;
  return timeBlocks >= 20;
}

/**
 * Record a music release (EP or Album).
 */
export function addMusicRelease(
  progress: MusicProgress | null,
  type: 'EP' | 'Album',
  year: number,
  income: number,
): MusicProgress {
  const current = progress ?? { releases: [] };
  return {
    releases: [
      ...current.releases,
      { type, releaseYear: year, income },
    ],
  };
}

/**
 * Check if player has released at least one EP or Album.
 */
export function hasReleasedEPOrAlbum(progress: MusicProgress | null): boolean {
  return (progress?.releases?.length ?? 0) > 0;
}

/**
 * Check if player has released at least one Album (not just EP).
 */
export function hasReleasedAlbum(progress: MusicProgress | null): boolean {
  return progress?.releases?.some((r) => r.type === 'Album') ?? false;
}

/**
 * Record an acting role (audition result).
 */
export function addActingRole(
  progress: ActingProgress | null,
  type: 'Commercial' | 'Movie' | 'TV Show',
  year: number,
  income: number,
  wasSuccessful: boolean,
): ActingProgress {
  const current = progress ?? { roles: [], hasAgent: false };
  return {
    ...current,
    roles: [
      ...current.roles,
      { type, year, income, wasSuccessful },
    ],
  };
}
