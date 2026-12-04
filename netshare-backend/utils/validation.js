import mongoose from "mongoose";

export const isValidEmail = (email) => {
  if (typeof email !== "string" || email.length > 254) return false;
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return re.test(email.trim().toLowerCase());
};

export const isStrongPassword = (password) => {
  // Strictly require a string within safe bcrypt bounds (8-128 chars),
  // containing at least 1 uppercase, 1 lowercase, and 1 digit.
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    return false;
  }
  const re = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,128}$/;
  return re.test(password);
};

export const isValidPhone = (phone) => {
  // Simple phone validation (10-15 digits, optional +)
  if (!phone) return true; // Phone is optional in our schema, handle empty
  const re = /^\+?[\d\s\-]{10,15}$/;
  return re.test(phone);
};

export const isValidObjectId = (id) => {
  return mongoose.Types.ObjectId.isValid(id);
};

export const isPositiveNumber = (num) => {
  return typeof num === "number" && num > 0;
};

export const isValidUrl = (url) => {
  try {
    new URL(url);
    return true;
  } catch (err) {
    return false;
  }
};
