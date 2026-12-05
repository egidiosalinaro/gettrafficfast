/**
 * The lengths an edited title, search title and description must keep
 * (lib/articles/edit.ts). A module of its own so the modal's form
 * (components/dashboard/article-edit-panel.tsx) reads them without pulling
 * the server side in.
 */
export const TITLE_MIN = 10;
export const TITLE_MAX = 120;
export const META_TITLE_MIN = 10;
export const META_TITLE_MAX = 70;
export const META_DESCRIPTION_MIN = 50;
export const META_DESCRIPTION_MAX = 170;
