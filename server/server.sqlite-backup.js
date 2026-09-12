require("dotenv").config();

const express = require("express");
const http = require("http");
const path = require("path");

const multer = require("multer");
const fs = require("fs");
const crypto = require("crypto");
const nodemailer = require("nodemailer");

const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcrypt");
const { Server } = require("socket.io");

const db = require("./database");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;


/* =====================================================
   RESTAURANT LOGO UPLOAD
===================================================== */

const logoDirectory =
    path.join(
        __dirname,
        "..",
        "public",
        "uploads",
        "logos"
    );


if (
    !fs.existsSync(
        logoDirectory
    )
) {

    fs.mkdirSync(
        logoDirectory,
        {
            recursive: true
        }
    );

}


const logoStorage =
    multer.diskStorage({

        destination:
            (req, file, callback) => {

                callback(
                    null,
                    logoDirectory
                );

            },


        filename:
            (req, file, callback) => {

                const extension =
                    path.extname(
                        file.originalname
                    ).toLowerCase();


                const filename =
                    `restaurant-logo-${Date.now()}${extension}`;


                callback(
                    null,
                    filename
                );

            }

    });


const logoUpload =
    multer({

        storage:
            logoStorage,

        limits: {
            fileSize:
                5 * 1024 * 1024
        },

        fileFilter:
            (req, file, callback) => {

                const allowed =
                    [
                        "image/png",
                        "image/jpeg",
                        "image/jpg",
                        "image/webp"
                    ];


                if (
                    allowed.includes(
                        file.mimetype
                    )
                ) {

                    callback(
                        null,
                        true
                    );

                } else {

                    callback(
                        new Error(
                            "Only PNG, JPG, JPEG and WEBP images are allowed."
                        )
                    );

                }

            }

    });


app.use(
    helmet({
        contentSecurityPolicy: false
    })
);

app.use(
    "/api",
    rateLimit({
        windowMs: 60 * 1000,
        max: 300,
        standardHeaders: true,
        legacyHeaders: false
    })
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(express.static(path.join(__dirname, "..", "public")));


/* =====================================================
   ADMIN AUTH + SECURE SESSIONS
===================================================== */

const SESSION_TTL_MS =
    8 * 60 * 60 * 1000;

const adminSessions = new Map();

function createAdminSession(admin) {

    const token =
        crypto.randomBytes(32).toString("hex");

    adminSessions.set(
        token,
        {
            adminId: admin.id,
            username: admin.username,
            expiresAt:
                Date.now() + SESSION_TTL_MS
        }
    );

    return token;
}


function destroyAdminSession(token) {
    if (token) {
        adminSessions.delete(token);
    }
}


function requireAdmin(req, res, next) {

    const token =
        req.headers["x-admin-token"];

    const session =
        token
            ? adminSessions.get(token)
            : null;

    if (!session) {
        return res.status(401).json({
            success: false,
            message: "Unauthorized"
        });
    }

    if (session.expiresAt <= Date.now()) {
        destroyAdminSession(token);

        return res.status(401).json({
            success: false,
            message: "Session expired. Please login again."
        });
    }

    req.admin = session;

    next();
}


/* Remove expired sessions periodically. */
setInterval(
    () => {
        const now = Date.now();

        for (const [token, session] of adminSessions) {
            if (session.expiresAt <= now) {
                adminSessions.delete(token);
            }
        }
    },
    30 * 60 * 1000
).unref();


/* =====================================================
   EMAIL / PASSWORD RECOVERY
===================================================== */

const SMTP_CONFIGURED = Boolean(
    process.env.SMTP_HOST &&
    process.env.SMTP_USER &&
    process.env.SMTP_PASS &&
    process.env.MAIL_FROM
);

const mailTransporter =
    SMTP_CONFIGURED
        ? nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port:
                Number(
                    process.env.SMTP_PORT || 587
                ),
            secure:
                String(
                    process.env.SMTP_SECURE || "false"
                ).toLowerCase() === "true",
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS
            }
        })
        : null;


const APP_BASE_URL =
    String(
        process.env.APP_BASE_URL ||
        `http://localhost:${PORT}`
    ).replace(/\/$/, "");


function normalizeEmail(value) {
    return String(value || "")
        .trim()
        .toLowerCase();
}


function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
        email
    );
}


function isValidUsername(username) {
    return /^[A-Za-z0-9._-]{3,40}$/.test(
        username
    );
}


async function sendPasswordResetEmail(
    recoveryEmail,
    resetUrl
) {

    if (!mailTransporter) {
        throw new Error(
            "Password recovery email is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS and MAIL_FROM in .env."
        );
    }

    await mailTransporter.sendMail({
        from: process.env.MAIL_FROM,
        to: recoveryEmail,
        subject:
            "Restaurant Admin Password Reset",
        text:
            `A password reset was requested for your restaurant admin account.\n\nUse this link to set a new password:\n${resetUrl}\n\nThis link expires in 15 minutes and can only be used once. If you did not request this, you can ignore this email.`,
        html: `
            <div style="font-family:Arial,sans-serif;line-height:1.6;color:#222;max-width:600px;margin:auto">
                <h2>Restaurant Admin Password Reset</h2>
                <p>A password reset was requested for your restaurant admin account.</p>
                <p>
                    <a href="${resetUrl}" style="display:inline-block;padding:12px 18px;background:#ff8a3d;color:#fff;text-decoration:none;border-radius:8px">
                        Reset Password
                    </a>
                </p>
                <p>This link expires in <strong>15 minutes</strong> and can only be used once.</p>
                <p>If you did not request this, you can ignore this email.</p>
            </div>
        `
    });
}


function hashResetToken(token) {
    return crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");
}


/* =====================================================
   ADMIN STATUS
===================================================== */

app.get(
    "/api/admin/status",
    (req, res) => {
        const admins = db
            .prepare(`
                SELECT
                    id,
                    recovery_email
                FROM admins
                ORDER BY id ASC
            `)
            .all();

        /*
         * A fresh installation needs setup.
         * Existing projects created before recovery-email support may
         * already contain the original single admin account without a
         * recovery email. Treat that exact legacy state as setup-required
         * so the owner can replace the old default credentials safely
         * through the setup screen without losing restaurant data.
         */
        const legacyAdminNeedsSetup =
            admins.length === 1 &&
            !admins[0].recovery_email;

        res.json({
            success: true,
            setupRequired:
                admins.length === 0 ||
                legacyAdminNeedsSetup
        });
    }
);


/* =====================================================
   ADMIN LOGOUT
===================================================== */

app.post(
    "/api/admin/logout",
    requireAdmin,
    (req, res) => {
        destroyAdminSession(
            req.headers["x-admin-token"]
        );

        res.json({
            success: true
        });
    }
);


/* =====================================================
   HEALTH
===================================================== */

app.get("/api/health", (req, res) => {
    res.json({
        success: true,
        message: "QR Restaurant Ordering System is running."
    });
});


/* =====================================================
   SETTINGS
===================================================== */

app.get("/api/settings", (req, res) => {
    try {
        const settings = db
            .prepare(`
                SELECT
                    restaurant_name,
                    description,
                    phone,
                    email,
                    address,
                    opening_hours,
                    logo,
                    tax_rate
                FROM business_settings
                WHERE id = 1
            `)
            .get();

        res.json({
            success: true,
            settings
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Unable to load settings."
        });
    }
});


/* =====================================================
   ADMIN RESTAURANT LOGO UPLOAD
===================================================== */

app.post(
    "/api/admin/upload-logo",
    requireAdmin,
    (req, res) => {

        logoUpload.single("logo")(
            req,
            res,
            error => {

                if (error) {

                    console.error(
                        "LOGO UPLOAD ERROR:",
                        error
                    );


                    return res
                        .status(400)
                        .json({
                            success: false,
                            message:
                                error.message ||
                                "Unable to upload logo."
                        });

                }


                if (!req.file) {

                    return res
                        .status(400)
                        .json({
                            success: false,
                            message:
                                "Please select a logo image."
                        });

                }


                const logoPath =
                    `/uploads/logos/${req.file.filename}`;


                res.json({
                    success: true,
                    message:
                        "Logo uploaded successfully.",
                    logo:
                        logoPath
                });

            }
        );

    }
);


/* =====================================================
   ADMIN SETTINGS
===================================================== */

app.put(
    "/api/admin/settings",
    requireAdmin,
    (req, res) => {

        try {

            const {
                restaurant_name,
                description,
                phone,
                email,
                address,
                opening_hours,
                tax_rate,
                logo
            } = req.body;


            const restaurantName =
                String(
                    restaurant_name || ""
                ).trim();


            const descriptionValue =
                String(
                    description || ""
                ).trim();


            const phoneValue =
                String(
                    phone || ""
                ).trim();


            const emailValue =
                String(
                    email || ""
                ).trim();


            const addressValue =
                String(
                    address || ""
                ).trim();


            const openingHoursValue =
                String(
                    opening_hours || ""
                ).trim();


            const logoValue =
                String(
                    logo || ""
                ).trim();


            const taxRate =
                Number(
                    tax_rate
                );


            if (!restaurantName) {

                return res.status(400).json({
                    success: false,
                    message:
                        "Restaurant name is required."
                });

            }


            if (
                !Number.isFinite(taxRate) ||
                taxRate < 0 ||
                taxRate > 100
            ) {

                return res.status(400).json({
                    success: false,
                    message:
                        "Tax rate must be between 0 and 100."
                });

            }


            db.prepare(`
                UPDATE business_settings

                SET
                    restaurant_name = ?,
                    description = ?,
                    phone = ?,
                    email = ?,
                    address = ?,
                    opening_hours = ?,
                    tax_rate = ?,
                    logo = ?

                WHERE id = 1
            `).run(
                restaurantName,
                descriptionValue,
                phoneValue,
                emailValue,
                addressValue,
                openingHoursValue,
                taxRate,
                logoValue
            );


            io.emit(
                "restaurant-settings-updated"
            );


            res.json({
                success: true,
                message:
                    "Restaurant profile updated successfully."
            });


        } catch (error) {

            console.error(
                "UPDATE SETTINGS ERROR:",
                error
            );


            res.status(500).json({
                success: false,
                message:
                    "Unable to update restaurant profile."
            });

        }
    }
);


/* =====================================================
   MENU
===================================================== */

app.get("/api/menu", (req, res) => {
    try {
        const categories = db
            .prepare(`
                SELECT
                    id,
                    name,
                    category_type,
                    display_order
                FROM categories
                WHERE active = 1
                ORDER BY display_order ASC, id ASC
            `)
            .all();

        const items = db
            .prepare(`
                SELECT
                    id,
                    category_id,
                    name,
                    description,
                    price,
                    image,
                    veg,
                    available
                FROM menu_items
                WHERE available = 1
                ORDER BY id ASC
            `)
            .all();

        const menu = categories.map(category => ({
            ...category,
            items: items.filter(
                item => item.category_id === category.id
            )
        }));

        res.json({
            success: true,
            menu
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Unable to load menu."
        });
    }
});


/* =====================================================
   TABLES
===================================================== */

app.get("/api/tables", (req, res) => {
    try {
        const tables = db
            .prepare(`
                SELECT
                    id,
                    table_number
                FROM restaurant_tables
                WHERE active = 1
                ORDER BY id ASC
            `)
            .all();

        res.json({
            success: true,
            tables
        });

    } catch (error) {
        console.error(error);

        res.status(500).json({
            success: false,
            message: "Unable to load tables."
        });
    }
});


/* =====================================================
   ADMIN LOGIN
===================================================== */

const adminLoginLimiter =
    rateLimit({
        windowMs:
            15 * 60 * 1000,
        max: 10,
        standardHeaders: true,
        legacyHeaders: false,
        message: {
            success: false,
            message:
                "Too many login attempts. Please try again later."
        }
    });


app.post(
    "/api/admin/login",
    adminLoginLimiter,
    async (req, res) => {

        try {

            const username =
                String(
                    req.body.username || ""
                ).trim();

            const password =
                String(
                    req.body.password || ""
                );

            if (!username || !password) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Username and password are required."
                });
            }

            const admin = db
                .prepare(`
                    SELECT
                        id,
                        username,
                        password,
                        recovery_email
                    FROM admins
                    WHERE username = ?
                `)
                .get(username);

            if (!admin) {
                return res.status(401).json({
                    success: false,
                    message:
                        "Invalid username or password."
                });
            }

            const valid =
                await bcrypt.compare(
                    password,
                    admin.password
                );

            if (!valid) {
                return res.status(401).json({
                    success: false,
                    message:
                        "Invalid username or password."
                });
            }

            const token =
                createAdminSession(admin);

            res.json({
                success: true,
                token,
                username: admin.username
            });

        } catch (error) {

            console.error(
                "ADMIN LOGIN ERROR:",
                error
            );

            res.status(500).json({
                success: false,
                message: "Login failed."
            });
        }
    }
);


/* =====================================================
   CREATE FIRST ADMIN
===================================================== */

app.post(
    "/api/admin/setup",
    adminLoginLimiter,
    async (req, res) => {

        try {

            const existingAdmins = db
                .prepare(`
                    SELECT
                        id,
                        recovery_email
                    FROM admins
                    ORDER BY id ASC
                `)
                .all();

            /*
             * Allow setup in two cases only:
             * 1. No admin exists (fresh installation).
             * 2. This is the original legacy database containing exactly
             *    one admin account with no recovery email. In that case
             *    setup replaces the old credentials while preserving the
             *    rest of the restaurant database.
             */
            const legacyAdmin =
                existingAdmins.length === 1 &&
                !existingAdmins[0].recovery_email
                    ? existingAdmins[0]
                    : null;

            if (existingAdmins.length > 0 && !legacyAdmin) {
                return res.status(409).json({
                    success: false,
                    message:
                        "Admin account is already configured. Please use the existing admin account or its password recovery option."
                });
            }

            const username =
                String(
                    req.body.username || ""
                ).trim();

            const password =
                String(
                    req.body.password || ""
                );

            const confirmPassword =
                String(
                    req.body.confirmPassword || ""
                );

            const recoveryEmail =
                normalizeEmail(
                    req.body.recoveryEmail
                );

            if (!isValidUsername(username)) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Username must be 3-40 characters and may contain letters, numbers, dots, underscores or hyphens."
                });
            }

            if (password.length < 8) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Password must contain at least 8 characters."
                });
            }

            if (password !== confirmPassword) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Passwords do not match."
                });
            }

            if (!isValidEmail(recoveryEmail)) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Enter a valid recovery email address."
                });
            }

            const hashedPassword =
                await bcrypt.hash(
                    password,
                    12
                );

            if (legacyAdmin) {
                db.prepare(`
                    UPDATE admins
                    SET
                        username = ?,
                        password = ?,
                        recovery_email = ?,
                        reset_token_hash = NULL,
                        reset_token_expires_at = NULL
                    WHERE id = ?
                `).run(
                    username,
                    hashedPassword,
                    recoveryEmail,
                    legacyAdmin.id
                );
            } else {
                db.prepare(`
                    INSERT INTO admins
                    (
                        username,
                        password,
                        recovery_email
                    )
                    VALUES (?, ?, ?)
                `).run(
                    username,
                    hashedPassword,
                    recoveryEmail
                );
            }

            res.status(201).json({
                success: true,
                message:
                    "Admin account created successfully."
            });

        } catch (error) {

            console.error(
                "ADMIN SETUP ERROR:",
                error
            );

            if (
                String(error.message)
                    .includes("UNIQUE")
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "That username is already in use."
                });
            }

            res.status(500).json({
                success: false,
                message:
                    "Unable to create admin account."
            });
        }
    }
);


/* =====================================================
   ADMIN ACCOUNT SETTINGS
===================================================== */

app.get(
    "/api/admin/account",
    requireAdmin,
    (req, res) => {

        const admin = db
            .prepare(`
                SELECT
                    username,
                    recovery_email
                FROM admins
                WHERE id = ?
            `)
            .get(req.admin.adminId);

        if (!admin) {
            return res.status(404).json({
                success: false,
                message: "Admin account not found."
            });
        }

        res.json({
            success: true,
            account: admin
        });
    }
);


app.put(
    "/api/admin/account",
    requireAdmin,
    async (req, res) => {

        try {

            const currentPassword =
                String(
                    req.body.currentPassword || ""
                );

            const username =
                String(
                    req.body.username || ""
                ).trim();

            const recoveryEmail =
                normalizeEmail(
                    req.body.recoveryEmail
                );

            const newPassword =
                String(
                    req.body.newPassword || ""
                );

            const confirmPassword =
                String(
                    req.body.confirmPassword || ""
                );

            if (!currentPassword) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Enter your current password to save account changes."
                });
            }

            if (!isValidUsername(username)) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid username."
                });
            }

            if (!isValidEmail(recoveryEmail)) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Enter a valid recovery email address."
                });
            }

            const admin = db
                .prepare(`
                    SELECT
                        id,
                        username,
                        password
                    FROM admins
                    WHERE id = ?
                `)
                .get(req.admin.adminId);

            if (!admin) {
                return res.status(404).json({
                    success: false,
                    message:
                        "Admin account not found."
                });
            }

            const valid =
                await bcrypt.compare(
                    currentPassword,
                    admin.password
                );

            if (!valid) {
                return res.status(401).json({
                    success: false,
                    message:
                        "Current password is incorrect."
                });
            }

            if (
                newPassword &&
                newPassword.length < 8
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "New password must contain at least 8 characters."
                });
            }

            if (
                newPassword &&
                newPassword !== confirmPassword
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "New passwords do not match."
                });
            }

            const duplicate = db
                .prepare(`
                    SELECT id
                    FROM admins
                    WHERE username = ?
                      AND id != ?
                `)
                .get(
                    username,
                    req.admin.adminId
                );

            if (duplicate) {
                return res.status(400).json({
                    success: false,
                    message:
                        "That username is already in use."
                });
            }

            const passwordHash =
                newPassword
                    ? await bcrypt.hash(
                        newPassword,
                        12
                    )
                    : admin.password;

            db.prepare(`
                UPDATE admins
                SET
                    username = ?,
                    password = ?,
                    recovery_email = ?,
                    reset_token_hash = NULL,
                    reset_token_expires_at = NULL
                WHERE id = ?
            `).run(
                username,
                passwordHash,
                recoveryEmail,
                req.admin.adminId
            );

            /* Invalidate all other sessions for this admin. */
            for (const [sessionToken, session] of adminSessions) {
                if (
                    session.adminId === req.admin.adminId &&
                    sessionToken !== req.headers["x-admin-token"]
                ) {
                    adminSessions.delete(sessionToken);
                }
            }

            req.admin.username = username;

            res.json({
                success: true,
                username,
                message:
                    "Admin account updated successfully."
            });

        } catch (error) {

            console.error(
                "UPDATE ADMIN ACCOUNT ERROR:",
                error
            );

            res.status(500).json({
                success: false,
                message:
                    "Unable to update admin account."
            });
        }
    }
);


/* =====================================================
   FORGOT PASSWORD
===================================================== */

const forgotPasswordLimiter =
    rateLimit({
        windowMs:
            15 * 60 * 1000,
        max: 5,
        standardHeaders: true,
        legacyHeaders: false
    });


app.post(
    "/api/admin/forgot-password",
    forgotPasswordLimiter,
    async (req, res) => {

        const genericMessage =
            "If the account exists and has a recovery email, a password reset link has been sent.";

        try {

            if (!SMTP_CONFIGURED) {
                return res.status(503).json({
                    success: false,
                    message:
                        "Password recovery email is not configured on this server yet."
                });
            }

            const identifier =
                String(
                    req.body.identifier || ""
                ).trim();

            if (!identifier) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Enter your username or recovery email."
                });
            }

            const admin = db
                .prepare(`
                    SELECT
                        id,
                        username,
                        recovery_email
                    FROM admins
                    WHERE username = ?
                       OR lower(recovery_email) = lower(?)
                `)
                .get(
                    identifier,
                    identifier
                );

            if (!admin || !admin.recovery_email) {
                return res.json({
                    success: true,
                    message: genericMessage
                });
            }

            const rawToken =
                crypto.randomBytes(32).toString("hex");

            const tokenHash =
                hashResetToken(rawToken);

            const expiresAt =
                Date.now() +
                15 * 60 * 1000;

            db.prepare(`
                UPDATE admins
                SET
                    reset_token_hash = ?,
                    reset_token_expires_at = datetime(?, 'unixepoch')
                WHERE id = ?
            `).run(
                tokenHash,
                Math.floor(
                    expiresAt / 1000
                ),
                admin.id
            );

            const resetUrl =
                `${APP_BASE_URL}/admin/reset-password.html?token=${encodeURIComponent(rawToken)}`;

            try {
                await sendPasswordResetEmail(
                    admin.recovery_email,
                    resetUrl
                );
            } catch (mailError) {
                db.prepare(`
                    UPDATE admins
                    SET
                        reset_token_hash = NULL,
                        reset_token_expires_at = NULL
                    WHERE id = ?
                `).run(admin.id);

                throw mailError;
            }

            res.json({
                success: true,
                message: genericMessage
            });

        } catch (error) {

            console.error(
                "FORGOT PASSWORD ERROR:",
                error.message
            );

            res.status(500).json({
                success: false,
                message:
                    "Unable to send the password recovery email right now."
            });
        }
    }
);


/* =====================================================
   RESET PASSWORD
===================================================== */

const resetPasswordLimiter =
    rateLimit({
        windowMs:
            15 * 60 * 1000,
        max: 10,
        standardHeaders: true,
        legacyHeaders: false
    });


app.post(
    "/api/admin/reset-password",
    resetPasswordLimiter,
    async (req, res) => {

        try {

            const token =
                String(
                    req.body.token || ""
                ).trim();

            const password =
                String(
                    req.body.password || ""
                );

            const confirmPassword =
                String(
                    req.body.confirmPassword || ""
                );

            if (!token) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid or missing reset link."
                });
            }

            if (password.length < 8) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Password must contain at least 8 characters."
                });
            }

            if (password !== confirmPassword) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Passwords do not match."
                });
            }

            const tokenHash =
                hashResetToken(token);

            const admin = db
                .prepare(`
                    SELECT
                        id,
                        username,
                        recovery_email
                    FROM admins
                    WHERE reset_token_hash = ?
                      AND reset_token_expires_at IS NOT NULL
                      AND datetime(reset_token_expires_at) > CURRENT_TIMESTAMP
                `)
                .get(tokenHash);

            if (!admin) {
                return res.status(400).json({
                    success: false,
                    message:
                        "This reset link is invalid or has expired."
                });
            }

            const passwordHash =
                await bcrypt.hash(
                    password,
                    12
                );

            db.prepare(`
                UPDATE admins
                SET
                    password = ?,
                    reset_token_hash = NULL,
                    reset_token_expires_at = NULL
                WHERE id = ?
            `).run(
                passwordHash,
                admin.id
            );

            /* Invalidate all currently active sessions. */
            for (const [sessionToken, session] of adminSessions) {
                if (session.adminId === admin.id) {
                    adminSessions.delete(sessionToken);
                }
            }

            if (SMTP_CONFIGURED && admin.recovery_email) {
                try {
                    await mailTransporter.sendMail({
                        from: process.env.MAIL_FROM,
                        to: admin.recovery_email,
                        subject:
                            "Restaurant Admin Password Changed",
                        text:
                            "Your restaurant admin password was changed successfully. If you did not make this change, secure your email account and contact your system administrator immediately."
                    });
                } catch (mailError) {
                    console.error(
                        "PASSWORD CHANGE EMAIL ERROR:",
                        mailError.message
                    );
                }
            }

            res.json({
                success: true,
                message:
                    "Password reset successfully. Please login with your new password."
            });

        } catch (error) {

            console.error(
                "RESET PASSWORD ERROR:",
                error
            );

            res.status(500).json({
                success: false,
                message:
                    "Unable to reset the password."
            });
        }
    }
);


/* =====================================================
   ADMIN CATEGORIES
===================================================== */

app.get(
    "/api/admin/categories",
    requireAdmin,
    (req, res) => {

        const categories = db
            .prepare(`
                SELECT
                    id,
                    name,
                    category_type,
                    display_order,
                    active
                FROM categories
                ORDER BY display_order ASC, id ASC
            `)
            .all();

        res.json({
            success: true,
            categories
        });
    }
);


app.post(
    "/api/admin/categories",
    requireAdmin,
    (req, res) => {

        try {

            const name =
                String(req.body.name || "").trim();

            const categoryType =
                String(
                    req.body.category_type ||
                    "restaurant"
                ).trim();

            if (
                !["restaurant", "cafe"]
                    .includes(categoryType)
            ) {

                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid category type."
                });

            }


            if (!name) {
                return res.status(400).json({
                    success: false,
                    message: "Category name is required."
                });
            }

            const highest =
                db.prepare(`
                    SELECT
                        COALESCE(
                            MAX(display_order),
                            0
                        ) AS value
                    FROM categories
                `).get();

            const result =
                db.prepare(`
                    INSERT INTO categories
                    (name, category_type, display_order)
                    VALUES (?, ?, ?)
                `).run(
                    name,
                    categoryType,
                    highest.value + 1
                );

            res.json({
                success: true,
                category: {
                    id: result.lastInsertRowid,
                    name,
                    category_type:
                        categoryType
                }
            });

        } catch (error) {

            if (
                String(error.message)
                    .includes("UNIQUE")
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Category already exists."
                });
            }

            console.error(error);

            res.status(500).json({
                success: false,
                message: "Unable to create category."
            });
        }
    }
);



/* =====================================================
   DELETE CATEGORY
===================================================== */

app.delete(
    "/api/admin/categories/:id",
    requireAdmin,
    (req, res) => {

        try {

            const id =
                Number(req.params.id);


            if (
                !Number.isInteger(id) ||
                id <= 0
            ) {

                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid category ID."
                });

            }


            const category =
                db.prepare(`
                    SELECT
                        id,
                        name
                    FROM categories
                    WHERE id = ?
                `).get(id);


            if (!category) {

                return res.status(404).json({
                    success: false,
                    message:
                        "Category not found."
                });

            }


            const orderReference =
                db.prepare(`
                    SELECT COUNT(*) AS count
                    FROM order_items
                    WHERE menu_item_id IN (
                        SELECT id
                        FROM menu_items
                        WHERE category_id = ?
                    )
                `).get(id);

            if (orderReference.count > 0) {
                return res.status(409).json({
                    success: false,
                    message:
                        `"${category.name}" cannot be permanently deleted because its menu items are already part of ${orderReference.count} order item(s). Mark those menu items unavailable instead.`
                });
            }

            const result =
                db.prepare(`
                    DELETE FROM categories
                    WHERE id = ?
                `).run(id);


            if (
                result.changes === 0
            ) {

                return res.status(404).json({
                    success: false,
                    message:
                        "Category could not be deleted."
                });

            }


            io.emit("menu-updated");


            res.json({
                success: true,
                message:
                    "Category deleted successfully.",
                category
            });

        } catch (error) {

            console.error(
                "DELETE CATEGORY ERROR:",
                error
            );


            res.status(500).json({
                success: false,
                message:
                    "Unable to delete category."
            });

        }

    }
);



/* =====================================================
   ADMIN MENU ITEMS
===================================================== */

app.get(
    "/api/admin/menu",
    requireAdmin,
    (req, res) => {

        const items = db
            .prepare(`
                SELECT
                    menu_items.id,
                    menu_items.category_id,
                    menu_items.name,
                    menu_items.description,
                    menu_items.price,
                    menu_items.image,
                    menu_items.veg,
                    menu_items.available,
                    categories.name AS category_name

                FROM menu_items

                JOIN categories
                    ON categories.id =
                       menu_items.category_id

                ORDER BY
                    categories.display_order ASC,
                    menu_items.id DESC
            `)
            .all();

        res.json({
            success: true,
            items
        });
    }
);


app.post(
    "/api/admin/menu",
    requireAdmin,
    (req, res) => {

        try {

            const {
                category_id,
                name,
                description,
                price,
                image,
                veg,
                available
            } = req.body;

            const cleanName =
                String(name || "").trim();

            const numericPrice =
                Number(price);

            if (!category_id) {
                return res.status(400).json({
                    success: false,
                    message: "Select a category."
                });
            }

            if (!cleanName) {
                return res.status(400).json({
                    success: false,
                    message: "Food name is required."
                });
            }

            if (
                !Number.isFinite(numericPrice) ||
                numericPrice < 0
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Enter a valid price."
                });
            }

            const result =
                db.prepare(`
                    INSERT INTO menu_items
                    (
                        category_id,
                        name,
                        description,
                        price,
                        image,
                        veg,
                        available
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                `).run(
                    Number(category_id),
                    cleanName,
                    String(description || "").trim(),
                    numericPrice,
                    String(image || "").trim(),
                    veg ? 1 : 0,
                    available === false ? 0 : 1
                );

            io.emit("menu-updated");

            res.json({
                success: true,
                id: result.lastInsertRowid
            });

        } catch (error) {

            console.error(error);

            res.status(500).json({
                success: false,
                message: "Unable to add menu item."
            });
        }
    }
);


/* =====================================================
   UPDATE MENU ITEM
===================================================== */

app.put(
    "/api/admin/menu/:id",
    requireAdmin,
    (req, res) => {

        try {

            const id =
                Number(req.params.id);

            const {
                category_id,
                name,
                description,
                price,
                image,
                veg,
                available
            } = req.body;

            const numericPrice =
                Number(price);

            if (!Number.isInteger(id)) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid item."
                });
            }

            if (
                !name ||
                !Number.isFinite(numericPrice) ||
                numericPrice < 0
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid menu information."
                });
            }

            db.prepare(`
                UPDATE menu_items

                SET
                    category_id = ?,
                    name = ?,
                    description = ?,
                    price = ?,
                    image = ?,
                    veg = ?,
                    available = ?,
                    updated_at = CURRENT_TIMESTAMP

                WHERE id = ?
            `).run(
                Number(category_id),
                String(name).trim(),
                String(description || "").trim(),
                numericPrice,
                String(image || "").trim(),
                veg ? 1 : 0,
                available ? 1 : 0,
                id
            );

            io.emit("menu-updated");

            res.json({
                success: true
            });

        } catch (error) {

            console.error(error);

            res.status(500).json({
                success: false,
                message: "Unable to update menu item."
            });
        }
    }
);


/* =====================================================
   DELETE MENU ITEM
===================================================== */

app.delete(
    "/api/admin/menu/:id",
    requireAdmin,
    (req, res) => {

        try {

            const id =
                Number(
                    req.params.id
                );


            if (
                !Number.isInteger(id)
            ) {

                return res
                    .status(400)
                    .json({
                        success: false,
                        message:
                            "Invalid menu item."
                    });

            }


            /* -----------------------------------------
               CHECK ITEM EXISTS
            ----------------------------------------- */

            const item =
                db.prepare(`
                    SELECT
                        id,
                        name
                    FROM menu_items
                    WHERE id = ?
                `).get(id);


            if (!item) {

                return res
                    .status(404)
                    .json({
                        success: false,
                        message:
                            "Menu item not found."
                    });

            }


            /* -----------------------------------------
               CHECK ORDER HISTORY
            ----------------------------------------- */

            const orderReference =
                db.prepare(`
                    SELECT
                        COUNT(*) AS count
                    FROM order_items
                    WHERE menu_item_id = ?
                `).get(id);


            if (
                orderReference.count > 0
            ) {

                return res
                    .status(409)
                    .json({
                        success: false,

                        message:
                            `"${item.name}" cannot be permanently deleted because it is already part of ${orderReference.count} order item(s). Mark it unavailable instead.`
                    });

            }


            /* -----------------------------------------
               DELETE ITEM
            ----------------------------------------- */

            const result =
                db.prepare(`
                    DELETE FROM menu_items
                    WHERE id = ?
                `).run(id);


            if (
                result.changes !== 1
            ) {

                return res
                    .status(500)
                    .json({
                        success: false,
                        message:
                            "Menu item could not be deleted."
                    });

            }


            /* -----------------------------------------
               UPDATE CONNECTED CLIENTS
            ----------------------------------------- */

            io.emit(
                "menu-updated"
            );


            res.json({
                success: true,

                message:
                    `"${item.name}" deleted successfully.`
            });


        } catch (error) {

            console.error(
                "DELETE MENU ITEM ERROR:",
                error
            );


            res
                .status(500)
                .json({
                    success: false,

                    message:
                        "Unable to delete menu item."
                });

        }

    }
);


/* =====================================================
   ADMIN ORDERS
===================================================== */

app.get(
    "/api/admin/orders",
    requireAdmin,
    (req, res) => {

        try {

            const orders =
                db.prepare(`
                    SELECT
                        id,
                        order_number,
                        order_type,
                        table_number,
                        customer_name,
                        customer_phone,
                        pickup_time,
                        subtotal,
                        tax,
                        total,
                        status,
                        notes,
                        created_at
                    FROM orders
                    ORDER BY
                        id DESC
                    LIMIT 100
                `).all();


            const getItems =
                db.prepare(`
                    SELECT
                        item_name,
                        quantity,
                        price,
                        total
                    FROM order_items
                    WHERE order_id = ?
                    ORDER BY id ASC
                `);


            const result =
                orders.map(order => ({
                    ...order,
                    items:
                        getItems.all(order.id)
                }));


            res.json({
                success: true,
                orders: result
            });


        } catch (error) {

            console.error(
                "LOAD ORDERS ERROR:",
                error
            );

            res.status(500).json({
                success: false,
                message:
                    "Unable to load orders."
            });
        }
    }
);


/* =====================================================
   UPDATE ORDER STATUS
===================================================== */

app.put(
    "/api/admin/orders/:id/status",
    requireAdmin,
    (req, res) => {

        try {

            const orderId =
                Number(req.params.id);

            const allowedStatuses = [
                "new",
                "accepted",
                "preparing",
                "ready",
                "completed",
                "cancelled"
            ];

            const status =
                String(
                    req.body.status || ""
                ).trim();


            if (
                !Number.isInteger(orderId)
            ) {

                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid order."
                });
            }


            if (
                !allowedStatuses.includes(
                    status
                )
            ) {

                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid order status."
                });
            }


            const result =
                db.prepare(`
                    UPDATE orders

                    SET
                        status = ?,
                        updated_at =
                            CURRENT_TIMESTAMP

                    WHERE id = ?
                `).run(
                    status,
                    orderId
                );


            if (result.changes === 0) {

                return res.status(404).json({
                    success: false,
                    message:
                        "Order not found."
                });
            }


            io.emit(
                "order-status-updated",
                {
                    orderId,
                    status
                }
            );


            res.json({
                success: true,
                status
            });


        } catch (error) {

            console.error(
                "UPDATE ORDER ERROR:",
                error
            );

            res.status(500).json({
                success: false,
                message:
                    "Unable to update order."
            });
        }
    }
);


/* =====================================================
   SOCKET.IO
===================================================== */

io.on("connection", socket => {

    console.log(
        "Client connected:",
        socket.id
    );

    socket.on("disconnect", () => {

        console.log(
            "Client disconnected:",
            socket.id
        );
    });
});


/* =====================================================
   CREATE ORDER
===================================================== */

app.post("/api/orders", (req, res) => {
    try {
        const {
            orderType,
            tableNumber,
            customerName,
            customerPhone,
            pickupTime,
            notes,
            items
        } = req.body;

        /* -----------------------------
           BASIC VALIDATION
        ----------------------------- */

        if (
            orderType !== "dine_in" &&
            orderType !== "takeaway"
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid order type."
            });
        }

        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Your cart is empty."
            });
        }


        /* -----------------------------
           DINE-IN VALIDATION
        ----------------------------- */

        if (
            orderType === "dine_in" &&
            !String(tableNumber || "").trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "Table number is required."
            });
        }


        /* -----------------------------
           TAKEAWAY VALIDATION
        ----------------------------- */

        if (orderType === "takeaway") {

            if (
                !String(customerName || "").trim()
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Customer name is required."
                });
            }

            if (
                !String(customerPhone || "").trim()
            ) {
                return res.status(400).json({
                    success: false,
                    message: "Mobile number is required."
                });
            }
        }


        /* -----------------------------
           GET CURRENT MENU PRICES
           FROM DATABASE
        ----------------------------- */

        const getItem =
            db.prepare(`
                SELECT
                    id,
                    name,
                    price,
                    available
                FROM menu_items
                WHERE id = ?
            `);


        const orderItems = [];

        let subtotal = 0;


        for (const cartItem of items) {

            const menuItem =
                getItem.get(
                    Number(cartItem.id)
                );


            if (!menuItem) {
                return res.status(400).json({
                    success: false,
                    message:
                        "One of the selected items no longer exists."
                });
            }


            if (!menuItem.available) {
                return res.status(400).json({
                    success: false,
                    message:
                        `${menuItem.name} is currently unavailable.`
                });
            }


            const quantity =
                Number(cartItem.quantity);


            if (
                !Number.isInteger(quantity) ||
                quantity < 1 ||
                quantity > 50
            ) {
                return res.status(400).json({
                    success: false,
                    message:
                        "Invalid item quantity."
                });
            }


            const itemTotal =
                Number(menuItem.price) *
                quantity;


            subtotal += itemTotal;


            orderItems.push({
                menuItemId: menuItem.id,
                name: menuItem.name,
                quantity,
                price: Number(menuItem.price),
                total: itemTotal
            });
        }


        /* -----------------------------
           TAX
        ----------------------------- */

        const settings =
            db.prepare(`
                SELECT tax_rate
                FROM business_settings
                WHERE id = 1
            `).get();


        const taxRate =
            Number(
                settings?.tax_rate || 0
            );


        const tax =
            Number(
                (
                    subtotal *
                    taxRate /
                    100
                ).toFixed(2)
            );


        const total =
            Number(
                (
                    subtotal +
                    tax
                ).toFixed(2)
            );


        /* -----------------------------
           ORDER NUMBER
        ----------------------------- */

        const orderNumber =
            `RB-${crypto
                .randomBytes(6)
                .toString("hex")
                .toUpperCase()}`;


        /* -----------------------------
           DATABASE TRANSACTION
        ----------------------------- */

        const createOrder =
            db.transaction(() => {

                const orderResult =
                    db.prepare(`
                        INSERT INTO orders
                        (
                            order_number,
                            order_type,
                            table_number,
                            customer_name,
                            customer_phone,
                            pickup_time,
                            subtotal,
                            tax,
                            total,
                            status,
                            notes
                        )
                        VALUES
                        (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)
                    `).run(
                        orderNumber,
                        orderType,
                        orderType === "dine_in"
                            ? String(
                                tableNumber || ""
                            ).trim()
                            : null,

                        String(
                            customerName || ""
                        ).trim() || null,

                        String(
                            customerPhone || ""
                        ).trim() || null,

                        orderType === "takeaway"
                            ? String(
                                pickupTime || ""
                            ).trim() || null
                            : null,

                        subtotal,
                        tax,
                        total,

                        String(
                            notes || ""
                        ).trim() || null
                    );


                const orderId =
                    orderResult.lastInsertRowid;


                const insertItem =
                    db.prepare(`
                        INSERT INTO order_items
                        (
                            order_id,
                            menu_item_id,
                            item_name,
                            quantity,
                            price,
                            total
                        )
                        VALUES
                        (?, ?, ?, ?, ?, ?)
                    `);


                for (const item of orderItems) {

                    insertItem.run(
                        orderId,
                        item.menuItemId,
                        item.name,
                        item.quantity,
                        item.price,
                        item.total
                    );
                }


                return orderId;
            });


        const orderId =
            createOrder();


        /* -----------------------------
           REAL-TIME ADMIN EVENT
        ----------------------------- */

        io.emit(
            "new-order",
            {
                orderId,
                orderNumber,
                orderType,
                tableNumber:
                    orderType === "dine_in"
                        ? tableNumber
                        : null,
                customerName:
                    customerName || null,
                total,
                itemCount:
                    orderItems.reduce(
                        (sum, item) =>
                            sum + item.quantity,
                        0
                    )
            }
        );


        /* -----------------------------
           RESPONSE
        ----------------------------- */

        res.status(201).json({
            success: true,

            order: {
                id: orderId,
                orderNumber,
                orderType,
                tableNumber:
                    orderType === "dine_in"
                        ? tableNumber
                        : null,

                customerName:
                    customerName || null,

                customerPhone:
                    customerPhone || null,

                pickupTime:
                    pickupTime || null,

                items: orderItems,

                subtotal,
                tax,
                taxRate,
                total,

                status: "new"
            }
        });


    } catch (error) {

        console.error(
            "CREATE ORDER ERROR:",
            error
        );

        res.status(500).json({
            success: false,
            message:
                "Unable to place your order."
        });
    }
});


/* =====================================================
   GET ORDER
===================================================== */

app.get(
    "/api/orders/:orderNumber",
    (req, res) => {

        try {

            const order =
                db.prepare(`
                    SELECT
                        id,
                        order_number,
                        order_type,
                        table_number,
                        customer_name,
                        customer_phone,
                        pickup_time,
                        subtotal,
                        tax,
                        total,
                        status,
                        notes,
                        created_at,
                        updated_at
                    FROM orders
                    WHERE order_number = ?
                `).get(
                    req.params.orderNumber
                );


            if (!order) {

                return res.status(404).json({
                    success: false,
                    message: "Order not found."
                });
            }


            const items =
                db.prepare(`
                    SELECT
                        item_name,
                        quantity,
                        price,
                        total
                    FROM order_items
                    WHERE order_id = ?
                    ORDER BY id ASC
                `).all(
                    order.id
                );


            res.json({
                success: true,

                order: {
                    ...order,
                    items
                }
            });


        } catch (error) {

            console.error(error);

            res.status(500).json({
                success: false,
                message:
                    "Unable to load order."
            });
        }
    }
);



/* =====================================================
   START
===================================================== */

async function startServer() {

   server.listen(
    PORT,
    "0.0.0.0",
    () => {

        const publicUrl =
            process.env.RENDER_EXTERNAL_URL ||
            `http://localhost:${PORT}`;

        console.log(`
========================================
 QR RESTAURANT ORDERING SYSTEM
========================================

 Server:
 ${publicUrl}

 Admin:
 ${publicUrl}/admin/login.html

========================================
        `);

    }
);
}

startServer();  


