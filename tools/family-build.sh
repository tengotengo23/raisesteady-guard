# Public verification material only. Parents must still opt in per profile.
# A custom authority supplies both its own public key and account URL.
if [ -z "${KG_TUTOR_KEY:-}" ]; then
  KG_TUTOR_KEY=B1b0V0q71FWklqbNY7g6BS6gJ36Zjj3PxuXe9MnRPGo
  KG_TUTOR_ACCOUNT=https://raisesteady.com/guard-ai/
fi
KG_TUTOR_ACCOUNT="${KG_TUTOR_ACCOUNT:-}"
