import { notify } from "@/lib/notify";
// src/features/wabot/presentation/stores/useWaBotStore.js
import { defineStore } from "pinia";
import { ref } from "vue";
import apiClient from "@/lib/apiClient";
import { 
  registerBotUseCase, 
  getGroupsUseCaseWa, 
  sendMessageUseCase, 
  waBotRepository 
} from "../../../../core/di/di";

export const useWaBotStore = defineStore("wabot", () => {
  // --- STATE ---
  // Bersihkan secret sensitif yang mungkin tersisa di localStorage dari versi lama
  try {
    localStorage.removeItem("wabot_admin_secret");
    localStorage.removeItem("wabot_api_key");
  } catch {
    // Abaikan jika storage tidak tersedia
  }

  // Simpan secret & API key hanya di memori (Pinia state), tidak di localStorage
  const apiKey = ref("");
  const baseUrl = ref(localStorage.getItem("wabot_base_url") || "");
  const adminSecret = ref("");

  const apiKeysList = ref([]); // State untuk list key
  const groups = ref([]);
  const backupTargets = ref([]); // State untuk Backup Targets
  const isLoading = ref(false);
  const isSending = ref(false);

  // --- DEPENDENCIES (Injected) ---
  const repositoryInstance = waBotRepository;
  const registerUseCaseInstance = registerBotUseCase;
  const getGroupsUseCaseInstance = getGroupsUseCaseWa;
  const sendMessageUseCaseInstance = sendMessageUseCase;

  // --- ACTIONS ---

  // 1. Sync Config dari Database Kainest
  async function loadConfig() {
    try {
      const { data } = await apiClient.get("/wabot/config");
      if (data.success && data.data) {
        const {
          baseUrl: dbUrl,
          adminSecret: dbSecret,
          apiKey: dbKey,
        } = data.data;

        // Normalisasi URL
        const normalizedUrl = dbUrl ? dbUrl.replace(/\/$/, "") : "";

        if (normalizedUrl && normalizedUrl !== baseUrl.value) {
          baseUrl.value = normalizedUrl;
          localStorage.setItem("wabot_base_url", normalizedUrl);
        }

        if (dbSecret) {
          adminSecret.value = dbSecret;
        }

        // Logic Baru: Jika di DB ada Key, pakai itu (hanya di memori)
        if (dbKey && dbKey !== apiKey.value) {
          apiKey.value = dbKey;
        }
      }
    } catch (error) {
      console.error("Gagal sync config:", error);
    }
  }

  // 2. Simpan Config ke Database Kainest
  async function saveConfigToDb(url, secret, key) {
    try {
      await apiClient.post("/wabot/config", {
        baseUrl: url,
        adminSecret: secret,
        apiKey: key, // Kirim key juga
      });

      // Update Local State (secret & apiKey hanya di memori, bukan localStorage)
      baseUrl.value = url;
      adminSecret.value = secret;
      if (key) apiKey.value = key;

      localStorage.setItem("wabot_base_url", url);
    } catch (error) {
      throw error;
    }
  }

  // 3. Connect/Generate Key (Ke Railway)
  // 3. Connect/Generate Key (Ke Railway)
  async function connectBot(url, appName, secret) {
    isLoading.value = true;
    try {
      // Normalisasi URL
      const cleanUrl = url.replace(/\/$/, "");
      const key = await registerUseCaseInstance.execute(cleanUrl, appName, secret);

      // Simpan URL & Secret & Key ke DB Kainest
      await saveConfigToDb(cleanUrl, secret, key);

      return true;
    } catch (error) {
      throw error;
    } finally {
      isLoading.value = false;
    }
  }

  // 4. Fetch Groups (Ke Railway)
  async function fetchGroups() {
    // Cek validitas data sebelum request
    if (!apiKey.value || !baseUrl.value) return;

    // --- TAMBAHKAN LOG INI ---
    // -------------------------

    isLoading.value = true;
    try {
      const result = await getGroupsUseCaseInstance.execute(
        baseUrl.value,
        apiKey.value
      );
      groups.value = result;
    } catch (error) {
      console.error("Gagal ambil grup:", error);
      // Jika 403, mungkin key salah/expired.
      // Opsional: apiKey.value = "";
    } finally {
      isLoading.value = false;
    }
  }

  // 5. Send Message
  async function sendMessage(target, message, isGroup) {
    isSending.value = true;
    try {
      await sendMessageUseCaseInstance.execute(baseUrl.value, apiKey.value, {
        phone: target,
        message,
        isGroup,
      });
      return true;
    } catch (error) {
      throw error;
    } finally {
      isSending.value = false;
    }
  }

  // 6. PERBAIKAN ACTION: Fetch All Keys (Pakai Repository)
  async function fetchApiKeysList() {
    if (!baseUrl.value || !adminSecret.value) {
      notify.warning("Base URL dan Admin Secret harus diisi dulu!");
      return;
    }

    isLoading.value = true;
    try {
      // Panggil Repository, bukan Axios langsung
      const keys = await repositoryInstance.getAllApiKeys(
        baseUrl.value,
        adminSecret.value
      );

      apiKeysList.value = keys; // Repository sudah mengembalikan array data
    } catch (error) {
      console.error("Gagal ambil list key:", error);
      notify.error("Gagal mengambil list API Key. Pastikan Admin Secret benar.");
    } finally {
      isLoading.value = false;
    }
  }

  // 7. ACTION BARU: Select Key dari List
  async function selectApiKey(selectedKey) {
    // Update State (in-memory only)
    apiKey.value = selectedKey;

    // Simpan ke DB Kainest agar sinkron
    await saveConfigToDb(baseUrl.value, adminSecret.value, selectedKey);

    // Refresh grup dengan key baru
    await fetchGroups();
  }

  function logout() {
    apiKey.value = "";
    adminSecret.value = "";
    localStorage.removeItem("wabot_api_key");
    localStorage.removeItem("wabot_admin_secret");
    groups.value = [];
    backupTargets.value = [];
  }

  // 8. ACTION BARU: Fech Backup Targets
  async function fetchBackupTargets() {
    if (!baseUrl.value || !apiKey.value) return;
    isLoading.value = true;
    try {
      const response = await fetch(`${baseUrl.value}/api/backup-targets`, {
        headers: {
          "x-api-key": apiKey.value
        }
      });
      const data = await response.json();
      if (data.status === "success") {
        backupTargets.value = data.data;
      }
    } catch (error) {
      console.error("Gagal fetch backup targets:", error);
    } finally {
      isLoading.value = false;
    }
  }

  // 9. ACTION BARU: Add Backup Target
  async function addBackupTarget(sessionId, chatId, chatName) {
    if (!baseUrl.value || !apiKey.value) return;
    try {
      const response = await fetch(`${baseUrl.value}/api/backup-targets`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey.value
        },
        body: JSON.stringify({ session_id: sessionId, chat_id: chatId, chat_name: chatName })
      });
      const data = await response.json();
      if (data.status === "error") throw new Error(data.message);
      
      await fetchBackupTargets(); // refresh list
      return true;
    } catch (error) {
      notify.error("Gagal menambah backup: " + error.message);
      return false;
    }
  }

  // 10. ACTION BARU: Remove Backup Target
  async function removeBackupTarget(id) {
    if (!baseUrl.value || !apiKey.value) return;
    try {
      const response = await fetch(`${baseUrl.value}/api/backup-targets/${id}`, {
        method: "DELETE",
        headers: {
          "x-api-key": apiKey.value
        }
      });
      const data = await response.json();
      if (data.status === "error") throw new Error(data.message);
      
      await fetchBackupTargets(); // refresh list
      return true;
    } catch (error) {
      notify.error("Gagal menghapus backup: " + error.message);
      return false;
    }
  }

  return {
    apiKey,
    baseUrl,
    adminSecret,
    groups,
    apiKeysList, // Export ini
    backupTargets, // Export ini
    isLoading,
    isSending,
    loadConfig,
    connectBot,
    fetchGroups,
    sendMessage,
    fetchApiKeysList, // Export ini
    selectApiKey, // Export ini
    fetchBackupTargets, // Export ini
    addBackupTarget, // Export ini
    removeBackupTarget, // Export ini
    logout,
  };
});
