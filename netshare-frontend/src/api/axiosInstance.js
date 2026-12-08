import axios from "axios";

const axiosInstance = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? "/api" : "http://localhost:8000/api"),
});

axiosInstance.interceptors.request.use((config) => {
  const token = localStorage.getItem("netshare_token");

  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  return config;
});

axiosInstance.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response?.status;
    const code = error.response?.data?.code || error.response?.data?.error?.code;
    if (
      status === 401 ||
      (status === 403 && code === "EMAIL_VERIFICATION_REQUIRED")
    ) {
      if (
        !status ||
        code === "TOKEN_REVOKED" ||
        code === "INVALID_TOKEN" ||
        code === "NO_TOKEN" ||
        code === "EMAIL_VERIFICATION_REQUIRED"
      ) {
        localStorage.removeItem("netshare_token");
        localStorage.removeItem("netshare_user");
      }
    }
    return Promise.reject(error);
  }
);

export default axiosInstance;
