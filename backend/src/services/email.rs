use std::time::Duration;

use lettre::{
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
    message::{Mailbox, MultiPart, SinglePart, header::ContentType},
    transport::smtp::authentication::Credentials,
};
use url::form_urlencoded;

use crate::{
    config::{SmtpConfig, SmtpTlsMode},
    error::AppError,
};

#[derive(Clone)]
pub struct Mailer {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
    public_base_url: String,
}

impl Mailer {
    pub fn from_config(cfg: &SmtpConfig, public_base_url: &str) -> Result<Self, String> {
        let from: Mailbox = cfg
            .from
            .parse()
            .map_err(|e| format!("Invalid SMTP_FROM address '{}': {e}", cfg.from))?;

        let mut builder = match cfg.tls_mode {
            SmtpTlsMode::StartTls => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&cfg.host)
                .map_err(|e| format!("Failed to configure SMTP STARTTLS relay: {e}"))?,
            SmtpTlsMode::Tls => AsyncSmtpTransport::<Tokio1Executor>::relay(&cfg.host)
                .map_err(|e| format!("Failed to configure SMTP TLS relay: {e}"))?,
            SmtpTlsMode::None => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&cfg.host),
        };

        builder = builder
            .port(cfg.port)
            .timeout(Some(Duration::from_secs(15)));

        if let (Some(username), Some(password)) = (&cfg.username, &cfg.password) {
            builder = builder.credentials(Credentials::new(username.clone(), password.clone()));
        }

        Ok(Self {
            transport: builder.build(),
            from,
            public_base_url: public_base_url.trim_end_matches('/').to_string(),
        })
    }

    pub async fn send_verification_email(
        &self,
        to_email: &str,
        display_name: &str,
        raw_token: &str,
    ) -> Result<(), AppError> {
        let message = self.build_verification_message(to_email, display_name, raw_token)?;
        self.transport.send(message).await.map_err(|err| {
            tracing::error!(error = %err, to = %to_email, "Failed to send verification email");
            AppError::Internal("Failed to send verification email.".to_string())
        })?;
        Ok(())
    }

    pub async fn send_password_reset_email(
        &self,
        to_email: &str,
        display_name: &str,
        raw_token: &str,
    ) -> Result<(), AppError> {
        let message = self.build_password_reset_message(to_email, display_name, raw_token)?;
        self.transport.send(message).await.map_err(|err| {
            tracing::error!(error = %err, to = %to_email, "Failed to send password reset email");
            AppError::Internal("Failed to send password reset email.".to_string())
        })?;
        Ok(())
    }

    pub async fn send_invitation_email(
        &self,
        to_email: &str,
        inviter_name: &str,
        operator_name: Option<&str>,
        privacy_policy_url: Option<&str>,
        raw_token: &str,
        expires_in_days: i64,
    ) -> Result<(), AppError> {
        let message = self.build_invitation_message(
            to_email,
            inviter_name,
            operator_name,
            privacy_policy_url,
            raw_token,
            expires_in_days,
        )?;
        self.transport.send(message).await.map_err(|err| {
            tracing::error!(error = %err, to = %to_email, "Failed to send invitation email");
            AppError::Internal("Failed to send invitation email.".to_string())
        })?;
        Ok(())
    }

    fn build_verification_message(
        &self,
        to_email: &str,
        display_name: &str,
        raw_token: &str,
    ) -> Result<Message, AppError> {
        let to_mailbox: Mailbox = to_email
            .parse()
            .map_err(|_| AppError::BadRequest("Invalid recipient email address.".to_string()))?;
        let link = build_action_link(&self.public_base_url, "verify_email", raw_token);
        let safe_name = escape_html(display_name);
        let safe_link = escape_html(&link);

        let text_body = format!(
            "Hi {display_name},\n\n\
Please verify your OpenFlow email address by opening the link below:\n\n\
{link}\n\n\
This link expires in 24 hours. If you did not create an OpenFlow account, you can ignore this email.\n"
        );

        let html_body = format!(
            r#"<!DOCTYPE html>
<html lang="en">
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0f172a; color: #e2e8f0; padding: 24px;">
  <div style="max-width: 520px; margin: 0 auto; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px;">
    <h2 style="margin: 0 0 12px; color: #f8fafc;">Verify your OpenFlow email</h2>
    <p style="margin: 0 0 16px; line-height: 1.5;">Hi {safe_name},</p>
    <p style="margin: 0 0 20px; line-height: 1.5;">Confirm your email address to activate your OpenFlow account.</p>
    <p style="margin: 0 0 20px;">
      <a href="{safe_link}" style="display: inline-block; background: #10b981; color: #020617; font-weight: 600; text-decoration: none; padding: 10px 18px; border-radius: 8px;">Verify Email Address</a>
    </p>
    <p style="margin: 0 0 8px; font-size: 13px; color: #94a3b8;">Or copy this link into your browser:</p>
    <p style="margin: 0 0 16px; font-size: 12px; word-break: break-all; color: #cbd5e1;">{safe_link}</p>
    <p style="margin: 0; font-size: 12px; color: #94a3b8;">This link expires in 24 hours. If you did not create an OpenFlow account, you can safely ignore this message.</p>
  </div>
</body>
</html>"#
        );

        Message::builder()
            .from(self.from.clone())
            .to(to_mailbox)
            .subject("Verify your OpenFlow email address")
            .multipart(
                MultiPart::alternative()
                    .singlepart(
                        SinglePart::builder()
                            .header(ContentType::TEXT_PLAIN)
                            .body(text_body),
                    )
                    .singlepart(
                        SinglePart::builder()
                            .header(ContentType::TEXT_HTML)
                            .body(html_body),
                    ),
            )
            .map_err(|err| AppError::Internal(format!("Failed to build verification email: {err}")))
    }

    fn build_password_reset_message(
        &self,
        to_email: &str,
        display_name: &str,
        raw_token: &str,
    ) -> Result<Message, AppError> {
        let to_mailbox: Mailbox = to_email
            .parse()
            .map_err(|_| AppError::BadRequest("Invalid recipient email address.".to_string()))?;
        let link = build_action_link(&self.public_base_url, "reset_password", raw_token);
        let safe_name = escape_html(display_name);
        let safe_link = escape_html(&link);

        let text_body = format!(
            "Hi {display_name},\n\n\
We received a request to reset your OpenFlow password. Open the link below to choose a new password:\n\n\
{link}\n\n\
This link expires in 30 minutes. Resetting your password will sign out all active sessions, while any existing two-factor authentication (2FA) remains enabled.\n\
If you did not request a password reset, you can ignore this email.\n"
        );

        let html_body = format!(
            r#"<!DOCTYPE html>
<html lang="en">
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0f172a; color: #e2e8f0; padding: 24px;">
  <div style="max-width: 520px; margin: 0 auto; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px;">
    <h2 style="margin: 0 0 12px; color: #f8fafc;">Reset your OpenFlow password</h2>
    <p style="margin: 0 0 16px; line-height: 1.5;">Hi {safe_name},</p>
    <p style="margin: 0 0 20px; line-height: 1.5;">Click the button below to set a new password for your OpenFlow account.</p>
    <p style="margin: 0 0 20px;">
      <a href="{safe_link}" style="display: inline-block; background: #10b981; color: #020617; font-weight: 600; text-decoration: none; padding: 10px 18px; border-radius: 8px;">Reset Password</a>
    </p>
    <p style="margin: 0 0 8px; font-size: 13px; color: #94a3b8;">Or copy this link into your browser:</p>
    <p style="margin: 0 0 16px; font-size: 12px; word-break: break-all; color: #cbd5e1;">{safe_link}</p>
    <p style="margin: 0; font-size: 12px; color: #94a3b8;">This link expires in 30 minutes. Resetting your password signs out all active sessions, and any existing two-factor authentication (2FA) stays enabled. If you did not request this, you can safely ignore this message.</p>
  </div>
</body>
</html>"#
        );

        Message::builder()
            .from(self.from.clone())
            .to(to_mailbox)
            .subject("Reset your OpenFlow password")
            .multipart(
                MultiPart::alternative()
                    .singlepart(
                        SinglePart::builder()
                            .header(ContentType::TEXT_PLAIN)
                            .body(text_body),
                    )
                    .singlepart(
                        SinglePart::builder()
                            .header(ContentType::TEXT_HTML)
                            .body(html_body),
                    ),
            )
            .map_err(|err| AppError::Internal(format!("Failed to build password reset email: {err}")))
    }

    fn build_invitation_message(
        &self,
        to_email: &str,
        inviter_name: &str,
        operator_name: Option<&str>,
        privacy_policy_url: Option<&str>,
        raw_token: &str,
        expires_in_days: i64,
    ) -> Result<Message, AppError> {
        let to_mailbox: Mailbox = to_email
            .parse()
            .map_err(|_| AppError::BadRequest("Invalid recipient email address.".to_string()))?;
        let link = build_action_link(&self.public_base_url, "invite", raw_token);
        let privacy_url = privacy_policy_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("{}/privacy", self.public_base_url.trim_end_matches('/')));
        let operator_label = operator_name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("the instance operator");
        let safe_inviter = escape_html(inviter_name);
        let safe_operator = escape_html(operator_label);
        let safe_link = escape_html(&link);
        let safe_privacy_url = escape_html(&privacy_url);
        let day_word = if expires_in_days == 1 { "day" } else { "days" };

        let text_body = format!(
            "Hi,\n\n\
{inviter_name} invited you to create an OpenFlow account on an instance operated by {operator_label}.\n\n\
Open the link below to set up your account:\n\n\
{link}\n\n\
This invitation expires in {expires_in_days} {day_word}. If you did not expect this invitation, you can ignore this email.\n\n\
Privacy notice: Your email address was used solely to send this invitation at {inviter_name}'s request (legitimate interest). If you do not accept, the invitation record is deleted 30 days after expiry. Read the Privacy Policy at {privacy_url}.\n"
        );

        let html_body = format!(
            r#"<!DOCTYPE html>
<html lang="en">
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0f172a; color: #e2e8f0; padding: 24px;">
  <div style="max-width: 520px; margin: 0 auto; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px;">
    <h2 style="margin: 0 0 12px; color: #f8fafc;">You're invited to join OpenFlow</h2>
    <p style="margin: 0 0 16px; line-height: 1.5;"><strong>{safe_inviter}</strong> invited you to create an OpenFlow account (operated by <strong>{safe_operator}</strong>).</p>
    <p style="margin: 0 0 20px;">
      <a href="{safe_link}" style="display: inline-block; background: #10b981; color: #020617; font-weight: 600; text-decoration: none; padding: 10px 18px; border-radius: 8px;">Create Your Account</a>
    </p>
    <p style="margin: 0 0 8px; font-size: 13px; color: #94a3b8;">Or copy this link into your browser:</p>
    <p style="margin: 0 0 16px; font-size: 12px; word-break: break-all; color: #cbd5e1;">{safe_link}</p>
    <p style="margin: 0 0 12px; font-size: 12px; color: #94a3b8;">This invitation expires in {expires_in_days} {day_word}. If you were not expecting this invitation, you can safely ignore this message.</p>
    <p style="margin: 0; font-size: 11px; line-height: 1.5; color: #94a3b8; border-top: 1px solid #334155; padding-top: 12px;">Privacy notice: Your email address was used solely to send this invitation at {safe_inviter}&apos;s request (legitimate interest). Unused invitations are deleted 30 days after expiry. See our <a href="{safe_privacy_url}" style="color: #34d399;">Privacy Policy</a> for details.</p>
  </div>
</body>
</html>"#
        );

        Message::builder()
            .from(self.from.clone())
            .to(to_mailbox)
            .subject("You're invited to join OpenFlow")
            .multipart(
                MultiPart::alternative()
                    .singlepart(
                        SinglePart::builder()
                            .header(ContentType::TEXT_PLAIN)
                            .body(text_body),
                    )
                    .singlepart(
                        SinglePart::builder()
                            .header(ContentType::TEXT_HTML)
                            .body(html_body),
                    ),
            )
            .map_err(|err| AppError::Internal(format!("Failed to build invitation email: {err}")))
    }
}

pub fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn build_action_link(public_base_url: &str, param: &str, token: &str) -> String {
    let query = form_urlencoded::Serializer::new(String::new())
        .append_pair(param, token)
        .finish();
    format!("{}/?{}", public_base_url.trim_end_matches('/'), query)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_mailer() -> Mailer {
        let cfg = SmtpConfig {
            host: "127.0.0.1".to_string(),
            port: 1025,
            username: None,
            password: None,
            from: "OpenFlow <noreply@openflow.local>".to_string(),
            tls_mode: SmtpTlsMode::None,
        };
        Mailer::from_config(&cfg, "https://budget.example.com/").unwrap()
    }

    #[test]
    fn escape_html_and_build_action_link_handle_special_characters() {
        assert_eq!(
            escape_html(r#"<script>"a&b'c"</script>"#),
            "&lt;script&gt;&quot;a&amp;b&#39;c&quot;&lt;/script&gt;"
        );
        assert_eq!(
            build_action_link("https://budget.example.com/", "verify_email", "of_ev_abc+123"),
            "https://budget.example.com/?verify_email=of_ev_abc%2B123"
        );
    }

    #[tokio::test]
    async fn builds_verification_and_password_reset_messages() {
        let mailer = sample_mailer();

        let verify_msg = mailer
            .build_verification_message("user@example.com", "Ola <Nordmann>", "of_ev_tok123")
            .unwrap();
        let verify_raw = String::from_utf8(verify_msg.formatted())
            .unwrap()
            .replace("=\r\n", "");
        assert!(verify_raw.contains("Verify your OpenFlow email address"));
        assert!(verify_raw.contains("verify_email=3Dof_ev_tok123") || verify_raw.contains("verify_email=of_ev_tok123"));
        assert!(verify_raw.contains("Ola &lt;Nordmann&gt;"));

        let reset_msg = mailer
            .build_password_reset_message("user@example.com", "Ola", "of_pr_tok456")
            .unwrap();
        let reset_raw = String::from_utf8(reset_msg.formatted())
            .unwrap()
            .replace("=\r\n", "");
        assert!(reset_raw.contains("Reset your OpenFlow password"));
        assert!(reset_raw.contains("reset_password=3Dof_pr_tok456") || reset_raw.contains("reset_password=of_pr_tok456"));

        let invite_msg = mailer
            .build_invitation_message(
                "guest@example.com",
                "Admin <Boss>",
                Some("Ola Nordmann"),
                None,
                "of_inv_tok789",
                7,
            )
            .unwrap();
        let invite_raw = String::from_utf8(invite_msg.formatted())
            .unwrap()
            .replace("=\r\n", "");
        assert!(invite_raw.contains("You're invited to join OpenFlow"));
        assert!(invite_raw.contains("invite=3Dof_inv_tok789") || invite_raw.contains("invite=of_inv_tok789"));
        assert!(invite_raw.contains("Admin &lt;Boss&gt;"));
        assert!(invite_raw.contains("Ola Nordmann"));
        assert!(invite_raw.contains("30 days after expiry"));
        assert_eq!(
            invite_raw
                .matches("https://budget.example.com/privacy")
                .count(),
            2
        );

        let custom_invite_msg = mailer
            .build_invitation_message(
                "guest@example.com",
                "Admin",
                None,
                Some("https://legal.example.org/privacy"),
                "of_inv_tok999",
                7,
            )
            .unwrap();
        let custom_invite_raw = String::from_utf8(custom_invite_msg.formatted())
            .unwrap()
            .replace("=\r\n", "");
        assert_eq!(
            custom_invite_raw
                .matches("https://legal.example.org/privacy")
                .count(),
            2
        );
    }
}
