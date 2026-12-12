import axios from "axios";

const API = axios.create({
  baseURL: "/api",
});

API.interceptors.request.use((config) => {
  const token = sessionStorage.getItem("token") || localStorage.getItem("token");

  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  return config;
});

API.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      const activeToken =
        sessionStorage.getItem("token") || localStorage.getItem("token");
      sessionStorage.removeItem("token");
      sessionStorage.removeItem("user");
      if (!activeToken || localStorage.getItem("token") === activeToken) {
        localStorage.removeItem("token");
        localStorage.removeItem("user");
      }
      window.dispatchEvent(new Event("session-expired"));
    }

    return Promise.reject(error);
  }
);

export default API;
