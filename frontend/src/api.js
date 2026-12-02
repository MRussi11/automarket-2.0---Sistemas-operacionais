import axios from 'axios';

// Endereço dos serviços descoberto em tempo de execução: usa o mesmo host em que o
// site foi aberto (localhost, IP da rede, nome da máquina...). Assim nenhum IP fica
// gravado no build. VITE_API_* só é usado se for definido explicitamente.
const host = `${window.location.protocol}//${window.location.hostname}`;
const base = (envValue, port) => envValue || `${host}:${port}`;

const attachToken = (instance) => {
  instance.interceptors.request.use((config) => {
    const token = localStorage.getItem('token');
    if (token) config.headers.Authorization = `Bearer ${token}`;
    return config;
  });
  return instance;
};

export const vehiclesApi = attachToken(axios.create({ baseURL: base(import.meta.env.VITE_API_VEHICLES, 8081) }));
export const negotiationsApi = attachToken(axios.create({ baseURL: base(import.meta.env.VITE_API_NEGOTIATIONS, 8082) }));
export const notificationsApi = attachToken(axios.create({ baseURL: base(import.meta.env.VITE_API_NOTIFICATIONS, 8083) }));

// Fotos salvas com "localhost" na URL passam a abrir pelo host atual (ex.: outra máquina da rede).
export const photoUrl = (url) =>
  url ? url.replace(/^https?:\/\/(localhost|127\.0\.0\.1)(?=[:/])/, host) : url;
