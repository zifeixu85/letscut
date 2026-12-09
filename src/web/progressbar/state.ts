import { create } from "zustand";

/** The bar picked in the picture: its frame and its control area are out. */
export const useBar = create<{ active: boolean; setActive: (on: boolean) => void }>((set) => ({
  active: false,
  setActive: (active) => set({ active }),
}));
