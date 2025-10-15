// server.js
const express = require("express");
const multer = require("multer");
const JSZip = require("jszip");
const xml2js = require("xml2js");
const path = require("path");
const fs = require("fs");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const app = express();
app.use(express.json());
app.use(cors());
app.use("/scorm-packages", express.static("scorm-packages"));

const JWT_SECRET = "your-secret-key";
const upload = multer({ dest: "uploads/" });

// In-memory storage (replace with database in production)
let users = [];
let scormPackages = [];
let userProgress = [];
app.use(express.static(path.join(__dirname, "build")));
app.get("/html", (req, res) => {
  res.sendFile(path.join(__dirname, "build", "index.html"));
});

// Authentication middleware
const authenticate = (req, res, next) => {
  const token = req.header("Authorization")?.replace("Bearer ", "");
  if (!token) {
    return res.status(401).json({ error: "Access denied" });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    res.status(401).json({ error: "Invalid token" });
  }
};

// User Registration
app.post("/api/register", async (req, res) => {
  try {
    const { email, password } = req.body;

    if (users.find((u) => u.email === email)) {
      return res.status(400).json({ error: "User already exists" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = { id: users.length + 1, email, password: hashedPassword };
    users.push(user);

    const token = jwt.sign({ userId: user.id, email: user.email }, JWT_SECRET);
    res.json({ token, user: { id: user.id, email: user.email } });
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// User Login
app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = users.find((u) => u.email === email);

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(400).json({ error: "Invalid credentials" });
    }

    const token = jwt.sign({ userId: user.id, email: user.email }, JWT_SECRET);
    res.json({ token, user: { id: user.id, email: user.email } });
  } catch (error) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// SCORM Package Upload
app.post(
  "/api/upload-scorm",
  authenticate,
  upload.single("scormFile"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No file uploaded" });
      }

      const zipData = fs.readFileSync(req.file.path);
      const zip = await JSZip.loadAsync(zipData);

      // Find imsmanifest.xml
      const manifestFile = zip.file("imsmanifest.xml");
      if (!manifestFile) {
        return res
          .status(400)
          .json({ error: "Invalid SCORM package: No imsmanifest.xml found" });
      }

      const manifestContent = await manifestFile.async("text");
      const parser = new xml2js.Parser();
      const manifest = await parser.parseStringPromise(manifestContent);

      // Extract package info
      const packageInfo = {
        id: scormPackages.length + 1,
        title: manifest.manifest.metadata[0].schema[0],
        version: manifest.manifest.metadata[0].schemaversion[0],
        organization:
          manifest.manifest.organizations[0].organization[0].$.title,
        launchUrl: findLaunchUrl(manifest),
        uploadedBy: req.user.userId,
        uploadDate: new Date(),
      };

      // Extract package contents
      const packageDir = `scorm-packages/package-${packageInfo.id}`;
      if (!fs.existsSync(packageDir)) {
        fs.mkdirSync(packageDir, { recursive: true });
      }

      // Extract all files
      for (const [filename, file] of Object.entries(zip.files)) {
        if (!file.dir) {
          const content = await file.async("nodebuffer");
          const filePath = path.join(packageDir, filename);
          const dir = path.dirname(filePath);

          if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
          }

          fs.writeFileSync(filePath, content);
        }
      }

      scormPackages.push(packageInfo);
      fs.unlinkSync(req.file.path); // Clean up uploaded file

      res.json(packageInfo);
    } catch (error) {
      console.error("Upload error:", error);
      res.status(500).json({ error: "Failed to process SCORM package" });
    }
  }
);

function findLaunchUrl(manifest) {
  try {
    const resources = manifest.manifest.resources[0].resource;
    const firstResource = resources[0];
    return firstResource.$.href;
  } catch (error) {
    return "index.html";
  }
}

// Get user progress
app.get("/api/progress/:packageId", authenticate, (req, res) => {
  const progress = userProgress.find(
    (p) =>
      p.userId === req.user.userId &&
      p.packageId === parseInt(req.params.packageId)
  );
  res.json(
    progress || {
      userId: req.user.userId,
      packageId: parseInt(req.params.packageId),
      score: 0,
      progress: 0,
      status: "not attempted",
    }
  );
});

// Save progress
app.post("/api/progress/:packageId", authenticate, (req, res) => {
  const { score, progress, status } = req.body;
  const packageId = parseInt(req.params.packageId);

  const existingIndex = userProgress.findIndex(
    (p) => p.userId === req.user.userId && p.packageId === packageId
  );

  const progressData = {
    userId: req.user.userId,
    packageId,
    score: score || 0,
    progress: progress || 0,
    status: status || "incomplete",
    lastUpdated: new Date(),
  };

  if (existingIndex >= 0) {
    userProgress[existingIndex] = progressData;
  } else {
    userProgress.push(progressData);
  }

  res.json(progressData);
});

// Get all SCORM packages
app.get("/api/scorm-packages", authenticate, (req, res) => {
  const packagesWithProgress = scormPackages.map((pkg) => {
    const progress = userProgress.find(
      (up) => up.userId === req.user.userId && up.packageId === pkg.id
    );
    return {
      ...pkg,
      userProgress: progress || {
        score: 0,
        progress: 0,
        status: "not attempted",
      },
    };
  });
  res.json(packagesWithProgress);
});

app.listen(3001, () => {
  console.log("SCORM LMS Server running on port 3001");
});
