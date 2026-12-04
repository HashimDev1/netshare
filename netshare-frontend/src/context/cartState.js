import { createContext, useContext } from "react";

export const CartContext = createContext({
  cart: null,
  itemCount: 0,
  loading: false,
  error: "",
  providerStatus: null,
  refreshCart: async () => null,
  addItem: async () => null,
  updateQuantity: async () => null,
  removeItem: async () => null,
  clearAll: async () => null,
});

export const useCart = () => useContext(CartContext);
